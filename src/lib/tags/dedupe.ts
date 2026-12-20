/**
 * Defensive display dedupe for tags.
 *
 * Production accumulated tens of thousands of duplicate tag rows (same
 * user_id + name) before migration 058 added UNIQUE(user_id, name).
 * Until 058 is applied, list UIs would render one chip per copy.
 * Keep the first row per name — callers should fetch ordered by
 * created_at asc so the survivor is the canonical (oldest) tag that
 * 058 will keep — and remember the duplicate ids as aliases so
 * "is this tag selected" checks still match contacts linked to a copy.
 */
export interface DedupedTag<T> {
  tag: T;
  aliasIds: string[];
}

export function dedupeTagsByName<T extends { id: string; name: string }>(
  tags: T[],
): DedupedTag<T>[] {
  const byName = new Map<string, DedupedTag<T>>();
  for (const tag of tags) {
    const existing = byName.get(tag.name);
    if (existing) {
      existing.aliasIds.push(tag.id);
    } else {
      byName.set(tag.name, { tag, aliasIds: [tag.id] });
    }
  }
  return [...byName.values()];
}

export function dedupedTagList<T extends { id: string; name: string }>(
  tags: T[],
): T[] {
  return dedupeTagsByName(tags).map((d) => d.tag);
}
