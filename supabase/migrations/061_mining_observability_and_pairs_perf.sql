-- ============================================================
-- 061: Mining observability + find_reply_pairs performance
--
-- Why (2026-12-23 pilot, 90d/500, 0 candidates, silent):
--   1. Migration 057 made ai_agent_runs client-read-only, but the
--      learning extractor (and other AI runs) insert audit rows with
--      the authenticated client and never checked the insert error.
--      Every run since 2026-12-20 was discarded silently — the
--      pilot's cost metric (ai_agent_runs) read zero.
--   2. find_reply_pairs (051) window-scans ALL of the user's
--      messages and only filters p_since afterwards. Via PostgREST
--      (authenticated statement timeout) that can blow the budget
--      before the first batch returns; the same endpoint already
--      504'd in 2026-09-01. This version starts from candidate
--      agent replies inside the window and finds each one's
--      immediately-preceding message via an indexed LATERAL lookup.
--      Pair semantics are unchanged: customer text immediately
--      followed by a human (agent, text, non-template) reply, with
--      agent_created_at > p_since, oldest first, LIMIT p_limit.
--      (Tie-break on id added for determinism when timestamps tie.)
--
-- Idempotent. Touches no table data. Apply AFTER merging the code
-- PR; mining works before it, but cost audit stays invisible and
-- the RPC stays slow until this runs.
--
-- Verification (run before AND after, counts must match):
--   select count(*) from find_reply_pairs(
--     '<owner-uuid>', now() - interval '90 days', 100000);
--   select count(*) from find_reply_pairs('<owner-uuid>', null, 100000);
--   -- anon must not execute:
--   select has_function_privilege('anon',
--     'find_reply_pairs(uuid, timestamptz, int)', 'execute'); -- false
--   -- insert policy exists:
--   select policyname, cmd from pg_policies
--    where tablename = 'ai_agent_runs'; -- SELECT + INSERT (own user)
-- ============================================================

BEGIN;

-- 1. Restore own-user INSERT on ai_agent_runs (audit/cost log).
--    SELECT stays own-user (057); UPDATE/DELETE remain service-role.
DROP POLICY IF EXISTS "Users can insert own AI runs" ON ai_agent_runs;
CREATE POLICY "Users can insert own AI runs" ON ai_agent_runs
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 2. Indexes for the candidate-first pair lookup.
CREATE INDEX IF NOT EXISTS idx_messages_agent_reply_created
  ON messages (created_at)
  WHERE sender_type = 'agent'
    AND content_type = 'text'
    AND template_name IS NULL;

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created_id_desc
  ON messages (conversation_id, created_at DESC, id DESC);

-- 3. find_reply_pairs: same signature/semantics as 050/051.
CREATE OR REPLACE FUNCTION find_reply_pairs(
  p_user_id UUID,
  p_since   TIMESTAMPTZ DEFAULT NULL,
  p_limit   INT DEFAULT 50
)
RETURNS TABLE(
  contact_id       UUID,
  customer_text    TEXT,
  agent_text       TEXT,
  agent_message_id UUID,
  agent_created_at TIMESTAMPTZ
) AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    conv.contact_id,
    prev.content_text,
    agent_msg.content_text,
    agent_msg.id,
    agent_msg.created_at
  FROM messages agent_msg
  JOIN conversations conv ON conv.id = agent_msg.conversation_id
  JOIN LATERAL (
    SELECT m.sender_type, m.content_type, m.content_text
    FROM messages m
    WHERE m.conversation_id = agent_msg.conversation_id
      AND (m.created_at, m.id) < (agent_msg.created_at, agent_msg.id)
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
  ) prev ON TRUE
  WHERE conv.user_id = p_user_id
    AND agent_msg.sender_type = 'agent'
    AND agent_msg.content_type = 'text'
    AND agent_msg.template_name IS NULL
    AND agent_msg.content_text IS NOT NULL
    AND (p_since IS NULL OR agent_msg.created_at > p_since)
    AND prev.sender_type = 'customer'
    AND prev.content_type = 'text'
    AND prev.content_text IS NOT NULL
  ORDER BY agent_msg.created_at ASC, agent_msg.id ASC
  LIMIT p_limit;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER
   SET search_path = public;

REVOKE ALL ON FUNCTION find_reply_pairs(UUID, TIMESTAMPTZ, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION find_reply_pairs(UUID, TIMESTAMPTZ, INT) TO authenticated, service_role;

COMMIT;
