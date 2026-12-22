-- ============================================================
-- 059_dashboard_message_aggregates.sql
--
-- Moves the dashboard's two message aggregations into Postgres:
--   * dashboard_conversations_series(p_user_id, p_days, p_tz)
--   * dashboard_response_time(p_user_id, p_tz)
--
-- Why: both widgets used to select raw rows from `messages` and
-- aggregate in the browser with NO pagination. PostgREST silently
-- caps a response at 1000 rows, so once a window held more than
-- 1000 messages the chart only received the OLDEST 1000 and the
-- recent days rendered as zero — "Conversas ao Longo do Tempo"
-- flatlined from 2026-12-01 in the 30d view (from 2026-10-09 in
-- the 90d view) while the 7d view, under the cap, stayed alive.
-- Same failure class as the inbox counters, the duplicate tags
-- (058) and repurchase_metrics (038), which already aggregates
-- set-based for exactly this reason.
--
-- Semantics preserved from the client code being replaced
-- (src/lib/dashboard/queries.ts):
--   * Series: one row per LOCAL calendar day for the last p_days
--     days (today included), incoming = sender_type 'customer',
--     outgoing = 'agent' + 'bot'. Days with no messages return 0.
--   * Response time: last 14 local days; per conversation, the
--     first unreplied customer message pairs with the next
--     agent/bot message (a customer burst counts once). Buckets
--     are by local day-of-week (0 = Monday) averaged over both
--     weeks, plus this-week / last-week (Mon-start) averages,
--     classified by the customer message's local day.
--   * "Local" is p_tz (default 'America/Sao_Paulo'); the client
--     passes the browser timezone so day boundaries match what
--     the user sees elsewhere in the dashboard.
--
-- Security (057 lessons): SECURITY DEFINER with pinned
-- search_path, auth.uid() guard (authenticated callers only read
-- their own tenant; service role with auth.uid() NULL allowed,
-- same as repurchase_metrics), owner-scoped through
-- conversations.user_id, EXECUTE revoked from PUBLIC/anon and
-- granted only to authenticated + service_role.
--
-- Idempotent: CREATE OR REPLACE + re-issued REVOKE/GRANT, safe to
-- re-run. No table data is touched. The client falls back to a
-- paginated raw fetch if these functions do not exist yet, so
-- deploying the code before applying this migration is safe.
--
-- Apply: paste into the Supabase SQL Editor (project
-- supabase-canary-curtain) and run. No destructive-operation
-- warning is expected (functions only).
--
-- Verify after applying (replace the UUID with the owner's):
--   select * from dashboard_conversations_series(
--     '<owner-uuid>', 30, 'America/Sao_Paulo');
--   -- expect 30 rows, recent days non-zero, matching:
--   select (m.created_at at time zone 'America/Sao_Paulo')::date d,
--          count(*) filter (where m.sender_type = 'customer') inc,
--          count(*) filter (where m.sender_type <> 'customer') out
--     from messages m
--     join conversations c on c.id = m.conversation_id
--    where c.user_id = '<owner-uuid>'
--      and m.created_at >= (date_trunc('day',
--            now() at time zone 'America/Sao_Paulo')
--            - interval '29 days') at time zone 'America/Sao_Paulo'
--    group by d order by d;
--   select dashboard_response_time('<owner-uuid>', 'America/Sao_Paulo');
--   -- expect {"buckets": [7 entries], "this_week_avg": ...,
--   --         "last_week_avg": ...}
--   select proname, has_function_privilege('anon', oid, 'execute')
--          as anon_exec
--     from pg_proc
--    where proname in ('dashboard_conversations_series',
--                      'dashboard_response_time');
--   -- expect anon_exec = false for both.
-- ============================================================

CREATE OR REPLACE FUNCTION dashboard_conversations_series(
  p_user_id UUID,
  p_days INT DEFAULT 30,
  p_tz TEXT DEFAULT 'America/Sao_Paulo'
)
RETURNS TABLE (day DATE, incoming BIGINT, outgoing BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_days INT := LEAST(GREATEST(COALESCE(p_days, 30), 1), 366);
  v_today DATE;
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_tz) THEN
    RAISE EXCEPTION 'invalid timezone: %', p_tz;
  END IF;

  v_today := (now() AT TIME ZONE p_tz)::date;

  RETURN QUERY
  WITH days AS (
    SELECT generate_series(
             v_today - (v_days - 1), v_today, interval '1 day'
           )::date AS d
  ),
  counts AS (
    SELECT (m.created_at AT TIME ZONE p_tz)::date AS d,
           COUNT(*) FILTER (WHERE m.sender_type = 'customer') AS inc,
           COUNT(*) FILTER (WHERE m.sender_type <> 'customer') AS out
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
     WHERE c.user_id = p_user_id
       AND m.created_at >= ((v_today - (v_days - 1))::timestamp
                            AT TIME ZONE p_tz)
       AND m.created_at <  ((v_today + 1)::timestamp AT TIME ZONE p_tz)
     GROUP BY 1
  )
  SELECT days.d,
         COALESCE(counts.inc, 0),
         COALESCE(counts.out, 0)
    FROM days
    LEFT JOIN counts ON counts.d = days.d
   ORDER BY days.d;
END;
$$;

REVOKE ALL ON FUNCTION dashboard_conversations_series(UUID, INT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION dashboard_conversations_series(UUID, INT, TEXT)
  TO authenticated, service_role;

COMMENT ON FUNCTION dashboard_conversations_series(UUID, INT, TEXT) IS
  'Dashboard "Conversas ao Longo do Tempo": incoming/outgoing message counts per local day (p_tz), aggregated in Postgres to avoid the PostgREST 1000-row cap. Migration 059.';

CREATE OR REPLACE FUNCTION dashboard_response_time(
  p_user_id UUID,
  p_tz TEXT DEFAULT 'America/Sao_Paulo'
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_today DATE;
  v_window_start TIMESTAMPTZ;
  v_this_week_start DATE;
  result JSONB;
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_tz) THEN
    RAISE EXCEPTION 'invalid timezone: %', p_tz;
  END IF;

  v_today := (now() AT TIME ZONE p_tz)::date;
  -- Same window as the old client query: from local start of day
  -- 13 days ago (14 local days including today).
  v_window_start := ((v_today - 13)::timestamp AT TIME ZONE p_tz);
  -- Monday of the current local week (isodow: Mon=1 .. Sun=7).
  v_this_week_start := v_today - (EXTRACT(ISODOW FROM v_today)::int - 1);

  WITH ordered AS (
    SELECT m.conversation_id,
           m.sender_type,
           m.created_at,
           -- Segment id: how many outbound messages precede this row
           -- in the conversation. A customer burst and the outbound
           -- reply that answers it share the same segment; the next
           -- customer message after a reply starts a new segment.
           COALESCE(SUM(CASE WHEN m.sender_type <> 'customer'
                             THEN 1 ELSE 0 END) OVER (
             PARTITION BY m.conversation_id
             ORDER BY m.created_at, m.id
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
           ), 0) AS segment
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
     WHERE c.user_id = p_user_id
       AND m.created_at >= v_window_start
  ),
  pairs AS (
    SELECT MIN(created_at) FILTER (WHERE sender_type = 'customer')
             AS customer_at,
           MIN(created_at) FILTER (WHERE sender_type <> 'customer')
             AS response_at
      FROM ordered
     GROUP BY conversation_id, segment
  ),
  samples AS (
    SELECT customer_at,
           EXTRACT(EPOCH FROM (response_at - customer_at)) / 60.0
             AS diff_min,
           (customer_at AT TIME ZONE p_tz)::date AS customer_day
      FROM pairs
     WHERE customer_at IS NOT NULL
       AND response_at IS NOT NULL
       AND response_at >= customer_at
  )
  SELECT jsonb_build_object(
    'buckets', (
      SELECT jsonb_agg(
               jsonb_build_object(
                 'dow', d.dow,
                 'avg_minutes', b.avg_minutes,
                 'samples', COALESCE(b.samples, 0)
               ) ORDER BY d.dow)
        FROM generate_series(0, 6) AS d(dow)
        LEFT JOIN (
          SELECT (EXTRACT(ISODOW FROM customer_day)::int - 1) AS dow,
                 AVG(diff_min) AS avg_minutes,
                 COUNT(*)::int AS samples
            FROM samples
           GROUP BY 1
        ) b ON b.dow = d.dow
    ),
    'this_week_avg', (
      SELECT AVG(diff_min) FROM samples
       WHERE customer_day >= v_this_week_start
    ),
    'last_week_avg', (
      SELECT AVG(diff_min) FROM samples
       WHERE customer_day >= v_this_week_start - 7
         AND customer_day < v_this_week_start
    )
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION dashboard_response_time(UUID, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION dashboard_response_time(UUID, TEXT)
  TO authenticated, service_role;

COMMENT ON FUNCTION dashboard_response_time(UUID, TEXT) IS
  'Dashboard first-response time: per-weekday buckets + this/last week averages over the last 14 local days (p_tz), aggregated in Postgres to avoid the PostgREST 1000-row cap. Migration 059.';
