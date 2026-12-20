-- ============================================================
-- 058_dedup_tags.sql
--
-- Collapses duplicate tag rows (same user_id + name) into the oldest
-- copy and adds the UNIQUE(user_id, name) index that migration 001
-- never had.
--
-- Why: production accumulated 43,432 tag rows for 16 names
-- (🛍️ Sutiã ×21,200, 🛍️ Kit ×12,229, 🛍️ Calcinha ×9,990). The
-- Woo order-ingestion ensureTag() used maybeSingle(), which errors
-- when duplicates exist, so every order inserted another copy.
-- Segmenting by a category tag silently matched only the contacts
-- linked to that one copy.
--
-- What it does, per (user_id, name):
--   1. Canonical tag = oldest row (created_at, tie-break id) — the
--      same copy the fixed ensureTag() and the UI dedupe prefer.
--   2. contact_tags links pointing at copies are re-pointed to the
--      canonical tag; links that would collide with an existing
--      (contact_id, canonical) pair are dropped. No contact loses
--      the tag: every contact linked to any copy ends up linked to
--      the canonical tag.
--   3. JSON references to copy ids are rewritten to the canonical
--      id where the shape is known:
--        - saved_audiences.filters.includeTagIds / excludeTagIds
--          (arrays; rewritten and de-duplicated)
--        - automations.trigger_config.tag_id
--        - automation_steps.step_config.tag_id
--        - flow_nodes.config.tag_id
--      Historical broadcasts.audience_filter is NOT rewritten: it
--      records how a past campaign was targeted, and retargeting
--      resolves recipients, not tag ids. A saved audience created
--      from Públicos before this migration is covered by (3) via
--      saved_audiences.
--   4. Duplicate tag rows are deleted.
--   5. UNIQUE INDEX tags(user_id, name) prevents recurrence.
--
-- Idempotent: re-running after success is a no-op (no duplicates to
-- collapse; index creation is IF NOT EXISTS).
--
-- Operational order:
--   * Deploy the accompanying code fix first (ensureTag oldest-copy
--     lookup + 23505 handling, UI dedupe). The code is correct both
--     before and after this migration; applying 058 first would make
--     the old maybeSingle() path work again for single-copy names
--     but leave the UI rendering duplicates until deploy.
--   * Take a backup / logical snapshot of tags + contact_tags +
--     saved_audiences before applying.
--   * Run in a low-traffic window: it rewrites ~112k contact_tags
--     rows and deletes ~43k tag rows in one transaction; order
--     ingestion inserting tags concurrently can block briefly on
--     the unique-index build at the end.
--
-- Post-apply verification (run manually):
--   select count(*) total, count(distinct (user_id, name)) pares
--     from public.tags;                       -- total = pares
--   select name, count(*) from public.tags
--     group by name having count(*) > 1;      -- 0 rows
--   select count(*) from public.contact_tags; -- <= before, and:
--   select t.name, count(distinct ct.contact_id) contatos
--     from public.tags t
--     join public.contact_tags ct on ct.tag_id = t.id
--     group by t.name order by contatos desc; -- category counts
--                                             -- match pre-058
--                                             -- distinct contacts
-- ============================================================

begin;

-- Map every duplicate copy to its canonical (oldest) tag.
create temp table tag_dedup_map on commit drop as
with ranked as (
  select
    id,
    first_value(id) over (
      partition by user_id, name
      order by created_at asc, id asc
    ) as canonical_id
  from public.tags
)
select id as dup_id, canonical_id
from ranked
where id <> canonical_id;

-- 1. Re-point contact links to the canonical tag, skipping contacts
--    already linked to it, then drop the copy links.
--    DISTINCT is load-bearing: a contact linked to two copies of the
--    same tag yields two identical (contact_id, canonical_id) rows
--    in this SELECT, and ON CONFLICT DO NOTHING does not dedupe
--    within the statement itself (23505 on first production attempt,
--    2026-12-20; transaction rolled back, nothing changed).
insert into public.contact_tags (contact_id, tag_id)
select distinct ct.contact_id, m.canonical_id
from public.contact_tags ct
join tag_dedup_map m on m.dup_id = ct.tag_id
on conflict (contact_id, tag_id) do nothing;

delete from public.contact_tags ct
using tag_dedup_map m
where ct.tag_id = m.dup_id;

-- 2. saved_audiences: rewrite includeTagIds / excludeTagIds arrays.
--    Only rows whose filters actually reference a duplicate change.
do $$
declare
  col text;
begin
  foreach col in array array['includeTagIds', 'excludeTagIds'] loop
    update public.saved_audiences sa
    set filters = jsonb_set(
      sa.filters,
      array[col],
      coalesce(
        (
          select jsonb_agg(distinct mapped_id)
          from (
            select coalesce(m.canonical_id::text, elem) as mapped_id
            from jsonb_array_elements_text(sa.filters -> col) as elem
            left join tag_dedup_map m on m.dup_id::text = elem
          ) rewritten
        ),
        '[]'::jsonb
      )
    )
    where jsonb_typeof(sa.filters -> col) = 'array'
      and exists (
        select 1
        from jsonb_array_elements_text(sa.filters -> col) as elem
        join tag_dedup_map m on m.dup_id::text = elem
      );
  end loop;
end $$;

-- 3. Single tag_id references in automation/flow JSON config.
update public.automations a
set trigger_config = jsonb_set(a.trigger_config, '{tag_id}', to_jsonb(m.canonical_id::text))
from tag_dedup_map m
where a.trigger_config ->> 'tag_id' = m.dup_id::text;

update public.automation_steps s
set step_config = jsonb_set(s.step_config, '{tag_id}', to_jsonb(m.canonical_id::text))
from tag_dedup_map m
where s.step_config ->> 'tag_id' = m.dup_id::text;

update public.flow_nodes n
set config = jsonb_set(n.config, '{tag_id}', to_jsonb(m.canonical_id::text))
from tag_dedup_map m
where n.config ->> 'tag_id' = m.dup_id::text;

-- 4. Delete the duplicate copies (contact_tags already re-pointed;
--    ON DELETE CASCADE has nothing left to cascade).
delete from public.tags t
using tag_dedup_map m
where t.id = m.dup_id;

-- 5. Prevent recurrence.
create unique index if not exists tags_user_id_name_unique
  on public.tags (user_id, name);

commit;
