-- ============================================================
-- 057: RLS / per-user scope hardening (T1b)
--
-- File only until applied by the operator. Order: deploy the T1b
-- code first, then apply this migration, then smoke-test inbox,
-- broadcasts, audiences/RFM and the public exchange page.
-- Service-role paths bypass RLS and are scoped in code; this
-- migration closes what an anon/authenticated PostgREST caller
-- could do directly.
--
-- Fixes:
--  1. exchanges: `OR auth.uid() IS NULL` gave anon full CRUD.
--  2. messages: INSERT WITH CHECK (true) allowed forged messages
--     into any conversation.
--  3. Child/FK tables: policies checked only the parent (or only
--     user_id), so rows could reference another tenant's contact/
--     tag/pipeline/etc. WITH CHECK now verifies every FK owner.
--  4. automation_logs / ai_agent_runs / contact_rfm_metrics:
--     read-only for clients (writes are service-role/definer).
--  5. SECURITY DEFINER helpers callable by PUBLIC (seed_*,
--     _bcast_bump, recompute_*) revoked; unguarded p_user_id
--     functions gain the auth.uid() guard the others already have.
--  6. Audience RPCs: the 046 overloads lost the 040 revokes, so
--     anon could call count/list/create_audience* with a victim
--     UUID (null auth.uid() reads as trusted service role inside).
--     ACLs restored on the current signatures; search_path pinned.
-- ============================================================

-- 1. exchanges -------------------------------------------------
DROP POLICY IF EXISTS "Users can manage own exchanges" ON exchanges;
CREATE POLICY "Users can manage own exchanges" ON exchanges
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c WHERE c.id = contact_id AND c.user_id = auth.uid()))
    AND (order_id IS NULL OR EXISTS (
      SELECT 1 FROM orders o WHERE o.id = order_id AND o.user_id = auth.uid()))
  );

-- 2. messages --------------------------------------------------
DROP POLICY IF EXISTS "Users can view own messages" ON messages;
DROP POLICY IF EXISTS "Service role can insert messages" ON messages;
CREATE POLICY "Users can view own messages" ON messages
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()));
CREATE POLICY "Users can insert into own conversations" ON messages
  FOR INSERT WITH CHECK (EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()));
CREATE POLICY "Users can update own messages" ON messages
  FOR UPDATE
  USING (EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()))
  WITH CHECK (EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()));
CREATE POLICY "Users can delete own messages" ON messages
  FOR DELETE USING (EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()));

-- 3. FK-owner checks -------------------------------------------
DROP POLICY IF EXISTS "Users can manage contact tags" ON contact_tags;
CREATE POLICY "Users can manage contact tags" ON contact_tags
  FOR ALL
  USING (EXISTS (SELECT 1 FROM contacts c
    WHERE c.id = contact_tags.contact_id AND c.user_id = auth.uid()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM contacts c
      WHERE c.id = contact_tags.contact_id AND c.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM tags t
      WHERE t.id = contact_tags.tag_id AND t.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can manage custom values" ON contact_custom_values;
CREATE POLICY "Users can manage custom values" ON contact_custom_values
  FOR ALL
  USING (EXISTS (SELECT 1 FROM contacts c
    WHERE c.id = contact_custom_values.contact_id AND c.user_id = auth.uid()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM contacts c
      WHERE c.id = contact_custom_values.contact_id AND c.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM custom_fields f
      WHERE f.id = contact_custom_values.custom_field_id AND f.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can manage broadcast recipients" ON broadcast_recipients;
CREATE POLICY "Users can manage broadcast recipients" ON broadcast_recipients
  FOR ALL
  USING (EXISTS (SELECT 1 FROM broadcasts b
    WHERE b.id = broadcast_recipients.broadcast_id AND b.user_id = auth.uid()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM broadcasts b
      WHERE b.id = broadcast_recipients.broadcast_id AND b.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM contacts c
      WHERE c.id = broadcast_recipients.contact_id AND c.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can manage steps of own automations" ON automation_steps;
CREATE POLICY "Users can manage steps of own automations" ON automation_steps
  FOR ALL
  USING (EXISTS (SELECT 1 FROM automations a
    WHERE a.id = automation_steps.automation_id AND a.user_id = auth.uid()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM automations a
      WHERE a.id = automation_steps.automation_id AND a.user_id = auth.uid())
    AND (parent_step_id IS NULL OR EXISTS (
      SELECT 1 FROM automation_steps ps
      JOIN automations pa ON pa.id = ps.automation_id
      WHERE ps.id = automation_steps.parent_step_id
        AND pa.user_id = auth.uid())));

-- message_reactions: message must belong to the named conversation.
DROP POLICY IF EXISTS "Users insert reactions on their conversations" ON message_reactions;
CREATE POLICY "Users insert reactions on their conversations" ON message_reactions
  FOR INSERT WITH CHECK (EXISTS (
    SELECT 1 FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = message_reactions.message_id
      AND m.conversation_id = message_reactions.conversation_id
      AND c.user_id = auth.uid()));
DROP POLICY IF EXISTS "Users update their own agent reactions" ON message_reactions;
CREATE POLICY "Users update their own agent reactions" ON message_reactions
  FOR UPDATE
  USING (
    actor_type = 'agent' AND actor_id = auth.uid()
    AND EXISTS (SELECT 1 FROM conversations c
      WHERE c.id = message_reactions.conversation_id AND c.user_id = auth.uid()))
  WITH CHECK (
    actor_type = 'agent' AND actor_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND m.conversation_id = message_reactions.conversation_id
        AND c.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can manage own conversations" ON conversations;
CREATE POLICY "Users can manage own conversations" ON conversations
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM contacts c
      WHERE c.id = conversations.contact_id AND c.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can manage own notes" ON contact_notes;
CREATE POLICY "Users can manage own notes" ON contact_notes
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM contacts c
      WHERE c.id = contact_notes.contact_id AND c.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can manage own deals" ON deals;
CREATE POLICY "Users can manage own deals" ON deals
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM pipelines p
      WHERE p.id = deals.pipeline_id AND p.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM pipeline_stages s
      WHERE s.id = deals.stage_id AND s.pipeline_id = deals.pipeline_id)
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c WHERE c.id = deals.contact_id AND c.user_id = auth.uid()))
    AND (conversation_id IS NULL OR EXISTS (
      SELECT 1 FROM conversations cv
      WHERE cv.id = deals.conversation_id AND cv.user_id = auth.uid()))
    AND (assigned_to IS NULL OR EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = deals.assigned_to AND p.user_id = auth.uid())));

DROP POLICY IF EXISTS "Users can manage own orders" ON orders;
CREATE POLICY "Users can manage own orders" ON orders
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c WHERE c.id = orders.contact_id AND c.user_id = auth.uid())));

DROP POLICY IF EXISTS "Users can manage own attributions" ON ad_attributions;
CREATE POLICY "Users can manage own attributions" ON ad_attributions
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM contacts c
      WHERE c.id = ad_attributions.contact_id AND c.user_id = auth.uid())
    AND (deal_id IS NULL OR EXISTS (
      SELECT 1 FROM deals d WHERE d.id = ad_attributions.deal_id AND d.user_id = auth.uid())));

-- RFM metrics are written only by recalculate_user_rfm (definer) /
-- service role. SELECT-only closes the forge-a-metric-then-list-
-- audience read chain at the source.
DROP POLICY IF EXISTS "Users can view own RFM metrics" ON contact_rfm_metrics;
CREATE POLICY "Users can view own RFM metrics" ON contact_rfm_metrics
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own KB entries" ON ai_knowledge_entries;
CREATE POLICY "Users can manage own KB entries" ON ai_knowledge_entries
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (agent_id IS NULL OR EXISTS (
      SELECT 1 FROM ai_agents a
      WHERE a.id = ai_knowledge_entries.agent_id AND a.user_id = auth.uid())));

DROP POLICY IF EXISTS "Users can manage own learning queue" ON ai_learning_queue;
CREATE POLICY "Users can manage own learning queue" ON ai_learning_queue
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (agent_id IS NULL OR EXISTS (
      SELECT 1 FROM ai_agents a
      WHERE a.id = ai_learning_queue.agent_id AND a.user_id = auth.uid()))
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c
      WHERE c.id = ai_learning_queue.contact_id AND c.user_id = auth.uid()))
    AND (knowledge_entry_id IS NULL OR EXISTS (
      SELECT 1 FROM ai_knowledge_entries k
      WHERE k.id = ai_learning_queue.knowledge_entry_id AND k.user_id = auth.uid()))
    AND (reviewed_by IS NULL OR reviewed_by = auth.uid()));

DROP POLICY IF EXISTS "Users can manage own email messages" ON email_messages;
CREATE POLICY "Users can manage own email messages" ON email_messages
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c
      WHERE c.id = email_messages.contact_id AND c.user_id = auth.uid()))
    AND (automation_id IS NULL OR EXISTS (
      SELECT 1 FROM automations a
      WHERE a.id = email_messages.automation_id AND a.user_id = auth.uid())));

-- flow_runs / enrollments / carts / auto-reply log: SELECT-only
-- policies gain FK-owner checks (writes are service-role only).
DROP POLICY IF EXISTS "Users see own flow runs" ON flow_runs;
CREATE POLICY "Users see own flow runs" ON flow_runs
  FOR SELECT USING (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM flows f
      WHERE f.id = flow_runs.flow_id AND f.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can view own enrollments" ON automation_enrollments;
CREATE POLICY "Users can view own enrollments" ON automation_enrollments
  FOR SELECT USING (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM automations a
      WHERE a.id = automation_enrollments.automation_id AND a.user_id = auth.uid())
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c
      WHERE c.id = automation_enrollments.contact_id AND c.user_id = auth.uid())));

DROP POLICY IF EXISTS "Users can view own abandoned carts" ON abandoned_carts;
CREATE POLICY "Users can view own abandoned carts" ON abandoned_carts
  FOR SELECT USING (
    auth.uid() = user_id
    AND (contact_id IS NULL OR EXISTS (
      SELECT 1 FROM contacts c
      WHERE c.id = abandoned_carts.contact_id AND c.user_id = auth.uid())));

-- 4. Client read-only logs --------------------------------------
DROP POLICY IF EXISTS "Users can view own automation logs" ON automation_logs;
CREATE POLICY "Users can view own automation logs" ON automation_logs
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own AI runs" ON ai_agent_runs;
CREATE POLICY "Users can view own AI runs" ON ai_agent_runs
  FOR SELECT USING (auth.uid() = user_id);

-- profiles: explicit WITH CHECK on UPDATE (was implicit).
DROP POLICY IF EXISTS "Users can update own profile" ON profiles;
CREATE POLICY "Users can update own profile" ON profiles
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 5. SECURITY DEFINER function surface --------------------------
-- Trigger/ops helpers: no direct caller needs EXECUTE. Triggers run
-- as the function owner, so revoking does not break them.
REVOKE ALL ON FUNCTION public._bcast_bump(UUID, TEXT, INT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._bcast_cols_for_status(TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.broadcast_recipient_aggregate_trigger()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recompute_broadcast_counts(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.normalize_storage_media_urls()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_updated_at_column()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._bcast_bump(UUID, TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.recompute_broadcast_counts(UUID) TO service_role;
-- Do NOT revoke storage_media_proxy_url(TEXT): the invoker normalize
-- trigger calls it as the DML user; it is a pure string function.

-- Seed helpers create automations/templates for an arbitrary
-- p_user_id: operator/service-role only from now on.
REVOKE ALL ON FUNCTION seed_promo_dly_multiplique_se(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seed_woo_order_notifications(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seed_woo_order_details_reply(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seed_birthday_and_magic_login(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seed_cart_abandoned(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seed_promo_dly_multiplique_se(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION seed_woo_order_notifications(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION seed_woo_order_details_reply(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION seed_birthday_and_magic_login(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION seed_cart_abandoned(UUID) TO service_role;
REVOKE ALL ON FUNCTION seed_optout_keyword(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seed_optout_keyword(UUID) TO service_role;

-- Unguarded p_user_id functions: same guard as the RFM/audience
-- family (service role has auth.uid() NULL and stays allowed).
CREATE OR REPLACE FUNCTION find_contact_id_by_phone(p_user_id UUID, p_phone TEXT)
RETURNS UUID AS $$
  SELECT id
  FROM contacts
  WHERE user_id = p_user_id
    AND (auth.uid() IS NULL OR auth.uid() = p_user_id)
    AND length(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g')) >= 8
    AND right(regexp_replace(phone, '\D', '', 'g'), 8)
        = right(regexp_replace(p_phone, '\D', '', 'g'), 8)
  ORDER BY created_at ASC
  LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions;

CREATE OR REPLACE FUNCTION rfm_segment_contacts(
  p_user_id UUID,
  p_segment TEXT,
  p_search  TEXT DEFAULT NULL,
  p_limit   INT  DEFAULT 50,
  p_offset  INT  DEFAULT 0
)
RETURNS TABLE(
  id UUID, name TEXT, phone TEXT, email TEXT,
  monetary_value NUMERIC, recency_days INT, frequency_count INT,
  total_count BIGINT
) AS $$
  SELECT
    c.id, c.name, c.phone, c.email,
    r.monetary_value, r.recency_days, r.frequency_count,
    count(*) OVER() AS total_count
  FROM contact_rfm_metrics r
  JOIN contacts c ON c.id = r.contact_id
  WHERE r.user_id = p_user_id
    AND c.user_id = p_user_id
    AND (auth.uid() IS NULL OR auth.uid() = p_user_id)
    AND r.segment = p_segment
    AND (
      p_search IS NULL OR p_search = '' OR
      c.name  ILIKE '%' || p_search || '%' OR
      c.phone ILIKE '%' || p_search || '%' OR
      c.email ILIKE '%' || p_search || '%'
    )
  ORDER BY r.monetary_value DESC, c.id
  LIMIT p_limit OFFSET p_offset;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions;

CREATE OR REPLACE FUNCTION filtered_audience_ids(
  p_user_id            UUID,
  p_segments           TEXT[],
  p_min_recency_days   INT,
  p_max_recency_days   INT,
  p_min_monetary       NUMERIC,
  p_max_monetary       NUMERIC,
  p_min_frequency      INT,
  p_product_name_like  TEXT
)
RETURNS TABLE(contact_id UUID, monetary_value NUMERIC) AS $$
  SELECT r.contact_id, r.monetary_value
  FROM contact_rfm_metrics r
  JOIN contacts c ON c.id = r.contact_id
  WHERE r.user_id = p_user_id
    AND c.user_id = p_user_id
    AND (auth.uid() IS NULL OR auth.uid() = p_user_id)
    AND c.phone NOT LIKE 'wooc_%'
    AND c.phone ~ '^[0-9]{12,13}$'
    AND (p_segments IS NULL OR r.segment = ANY(p_segments))
    AND (p_min_recency_days IS NULL OR r.recency_days >= p_min_recency_days)
    AND (p_max_recency_days IS NULL OR r.recency_days <= p_max_recency_days)
    AND (p_min_monetary IS NULL OR r.monetary_value >= p_min_monetary)
    AND (p_max_monetary IS NULL OR r.monetary_value <= p_max_monetary)
    AND (p_min_frequency IS NULL OR r.frequency_count >= p_min_frequency)
    AND (
      p_product_name_like IS NULL OR EXISTS (
        SELECT 1 FROM orders o
        CROSS JOIN LATERAL jsonb_array_elements(o.line_items) AS li
        WHERE o.contact_id = r.contact_id
          AND o.user_id = p_user_id
          AND li->>'name' ILIKE '%' || p_product_name_like || '%'
      )
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions;

-- CREATE OR REPLACE preserves grants; re-assert the intended ones.
-- App calls find_contact_id_by_phone with the admin client only.
REVOKE ALL ON FUNCTION find_contact_id_by_phone(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION find_contact_id_by_phone(UUID, TEXT)
  TO service_role;
REVOKE ALL ON FUNCTION rfm_segment_contacts(UUID, TEXT, TEXT, INT, INT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION rfm_segment_contacts(UUID, TEXT, TEXT, INT, INT)
  TO authenticated, service_role;
REVOKE ALL ON FUNCTION filtered_audience_ids(UUID, TEXT[], INT, INT, NUMERIC, NUMERIC, INT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION filtered_audience_ids(UUID, TEXT[], INT, INT, NUMERIC, NUMERIC, INT, TEXT)
  TO service_role;

-- Audience RPC ACLs on the CURRENT (046/049) signatures. The 040
-- revokes applied to overloads that 048 dropped; the live overloads
-- kept default PUBLIC execute, and the internal guard treats a null
-- auth.uid() (anon) as trusted service role.
REVOKE ALL ON FUNCTION audience_rows(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION audience_rows(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  TO service_role;
REVOKE ALL ON FUNCTION count_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION count_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  TO authenticated, service_role;
REVOKE ALL ON FUNCTION list_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT,TEXT,INT,INT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION list_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT,TEXT,INT,INT)
  TO authenticated, service_role;
REVOKE ALL ON FUNCTION create_audience_campaign(UUID,TEXT,TEXT,TEXT,JSONB,INTEGER,NUMERIC,INT,TEXT,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_audience_campaign(UUID,TEXT,TEXT,TEXT,JSONB,INTEGER,NUMERIC,INT,TEXT,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  TO authenticated, service_role;

-- Admin-only / unused RPCs: drop authenticated execute (cron and
-- engines use the service role; guards remain as defense in depth).
REVOKE ALL ON FUNCTION count_filtered_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,TEXT)
  FROM authenticated;
REVOKE ALL ON FUNCTION birthday_contacts_today(UUID,DATE,INT) FROM authenticated;
REVOKE ALL ON FUNCTION birthday_month_contacts_today(UUID,DATE,INT) FROM authenticated;
REVOKE ALL ON FUNCTION match_ai_knowledge(extensions.vector(1536),INT,DOUBLE PRECISION)
  FROM anon;
REVOKE ALL ON FUNCTION match_ai_knowledge_admin(UUID,extensions.vector(1536),INT,DOUBLE PRECISION)
  FROM anon;

-- Pin search_path on definer/invoker helpers that lacked it.
-- public, extensions matches the 019/020 precedent (vector/unaccent).
ALTER FUNCTION seed_promo_dly_multiplique_se(UUID) SET search_path = public, extensions;
ALTER FUNCTION seed_woo_order_notifications(UUID) SET search_path = public, extensions;
ALTER FUNCTION seed_woo_order_details_reply(UUID) SET search_path = public, extensions;
ALTER FUNCTION seed_birthday_and_magic_login(UUID) SET search_path = public, extensions;
ALTER FUNCTION seed_cart_abandoned(UUID) SET search_path = public, extensions;
ALTER FUNCTION seed_optout_keyword(UUID) SET search_path = public, extensions;
ALTER FUNCTION rfm_insights(UUID) SET search_path = public, extensions;
ALTER FUNCTION sync_rfm_tags(UUID) SET search_path = public, extensions;
ALTER FUNCTION recalculate_user_rfm(UUID) SET search_path = public, extensions;
ALTER FUNCTION repurchase_metrics(UUID) SET search_path = public, extensions;
ALTER FUNCTION create_segment_campaign(UUID,TEXT,TEXT,TEXT,JSONB,TEXT[],INTEGER)
  SET search_path = public, extensions;
ALTER FUNCTION count_filtered_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,TEXT)
  SET search_path = public, extensions;
ALTER FUNCTION create_filtered_campaign(UUID,TEXT,TEXT,TEXT,JSONB,INTEGER,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,TEXT)
  SET search_path = public, extensions;
ALTER FUNCTION birthday_contacts_today(UUID,DATE,INT) SET search_path = public, extensions;
ALTER FUNCTION birthday_month_contacts_today(UUID,DATE,INT) SET search_path = public, extensions;
ALTER FUNCTION broadcast_performance(UUID,INT) SET search_path = public, extensions;
ALTER FUNCTION find_reply_pairs(UUID,TIMESTAMPTZ,INT) SET search_path = public, extensions;
ALTER FUNCTION audience_rows(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  SET search_path = public, extensions;
ALTER FUNCTION count_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  SET search_path = public, extensions;
ALTER FUNCTION list_audience(UUID,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT,TEXT,INT,INT)
  SET search_path = public, extensions;
ALTER FUNCTION create_audience_campaign(UUID,TEXT,TEXT,TEXT,JSONB,INTEGER,NUMERIC,INT,TEXT,TEXT[],INT,INT,NUMERIC,NUMERIC,INT,INT,NUMERIC,NUMERIC,TEXT,TEXT,DATE,DATE,INT,UUID[],UUID[],INT)
  SET search_path = public, extensions;
ALTER FUNCTION rename_message_template(UUID,TEXT) SET search_path = public, extensions;
ALTER FUNCTION claim_broadcast_recipients(UUID,INT) SET search_path = public, extensions;
ALTER FUNCTION recency_candidates(UUID,UUID,INT,INT,INT) SET search_path = public, extensions;
ALTER FUNCTION recency_candidates_count(UUID,UUID,INT,INT) SET search_path = public, extensions;
ALTER FUNCTION regua_report(UUID,INT) SET search_path = public, extensions;
