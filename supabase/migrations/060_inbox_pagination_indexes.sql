-- ============================================================
-- 060_inbox_pagination_indexes.sql
--
-- Indexes for the server-paginated inbox list + latest-page thread
-- (quick wins + paginação server-side, aprovado 2026-12-22).
--
-- What the new queries look like:
--   * Conversation list, one keyset page at a time:
--       where archived_at is null
--         [and status = $1] [and unread_count > 0]
--         [and not campaign noise]
--         [and (last_message_at, id) strictly after the cursor]
--       order by last_message_at desc nulls last, id desc
--       limit 51
--     plus exact head counts for the filter chips with the same
--     predicates.
--   * Message thread, latest page + "carregar anteriores":
--       where conversation_id = $1
--         [and (created_at, id) strictly before the cursor]
--       order by created_at desc, id desc
--       limit 101
--
-- Existing coverage: idx_conversations_active (034) is
-- (user_id, last_message_at DESC) WHERE archived_at IS NULL — close,
-- but it has no id tie-break, so keyset pages with equal
-- last_message_at cannot be served purely from the index order, and
-- status-filtered pages/counts still filter after the scan.
-- idx_messages_conversation_created (051) is
-- (conversation_id, created_at) — ascending, no id tie-break.
--
-- This migration adds:
--   1. conversations (user_id, last_message_at DESC NULLS LAST, id DESC)
--      WHERE archived_at IS NULL
--      — the default list page + chip counts in index order.
--      (Partial on archived_at IS NULL instead of indexing
--      archived_at itself: archived rows are never listed, so they
--      should not occupy the index at all. Same choice as 034.)
--   2. conversations (user_id, status, last_message_at DESC NULLS LAST,
--      id DESC) WHERE archived_at IS NULL
--      — status chips (Aberto/Pendente/Fechado) pages + counts.
--   3. messages (conversation_id, created_at DESC, id DESC)
--      — latest page and backwards keyset pages in index order.
--
-- No RPC, no schema change, no data rewrite. The accompanying code
-- is CORRECT WITHOUT this migration (same queries, less index
-- help), so deploy/apply order is free:
--   * vs migration 059 (Painel chart RPCs, PR #42 draft): fully
--     independent — 059 and 060 can be applied in any order, or
--     either one alone.
--   * code before 060: fine (queries just scan/sort more).
--   * 060 before code: fine (unused indexes, negligible write cost
--     at this scale: ~11k conversations).
--
-- Idempotent: every index is CREATE INDEX IF NOT EXISTS; re-running
-- is a no-op. Plain (non-CONCURRENT) builds: at ~11k conversations
-- each build is milliseconds; the brief write lock on conversations
-- / messages is acceptable in a low-traffic window. If the tables
-- grow by orders of magnitude, rebuild CONCURRENTLY outside a
-- transaction instead.
--
-- Operational order:
--   * No backup needed (indexes only, no data touched), but apply
--     in a low-traffic window anyway for the brief locks.
--   * Apply 059 and 060 in whichever order the operator prefers;
--     neither depends on the other.
--
-- Post-apply verification (run manually):
--   select indexname, indexdef from pg_indexes
--    where indexname in (
--      'idx_conversations_inbox_page',
--      'idx_conversations_inbox_status_page',
--      'idx_messages_conversation_latest');
--   -- 3 rows.
--
--   -- Default first page should be an index scan, no Sort node:
--   explain analyze
--   select id, last_message_at from public.conversations
--    where user_id = '<user-uuid>' and archived_at is null
--      and (last_message_sender_type is null
--           or last_message_sender_type <> 'bot'
--           or unread_count > 0)
--    order by last_message_at desc nulls last, id desc
--    limit 51;
--
--   -- Status page likewise:
--   explain analyze
--   select id, last_message_at from public.conversations
--    where user_id = '<user-uuid>' and archived_at is null
--      and status = 'open'
--    order by last_message_at desc nulls last, id desc
--    limit 51;
--
--   -- Latest thread page likewise:
--   explain analyze
--   select id, created_at from public.messages
--    where conversation_id = '<conversation-uuid>'
--    order by created_at desc, id desc
--    limit 101;
--
--   -- Chip count sanity (compare with the UI chips, campaigns hidden):
--   select status, count(*) from public.conversations
--    where user_id = '<user-uuid>' and archived_at is null
--      and (last_message_sender_type is null
--           or last_message_sender_type <> 'bot'
--           or unread_count > 0)
--    group by status;
--   select count(*) as campanhas_ocultas from public.conversations
--    where user_id = '<user-uuid>' and archived_at is null
--      and last_message_sender_type = 'bot' and unread_count = 0;
-- ============================================================

begin;

create index if not exists idx_conversations_inbox_page
  on public.conversations (user_id, last_message_at desc nulls last, id desc)
  where archived_at is null;

create index if not exists idx_conversations_inbox_status_page
  on public.conversations (user_id, status, last_message_at desc nulls last, id desc)
  where archived_at is null;

create index if not exists idx_messages_conversation_latest
  on public.messages (conversation_id, created_at desc, id desc);

commit;
