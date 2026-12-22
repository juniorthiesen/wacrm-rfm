/**
 * Pure logic for the server-paginated inbox conversation list.
 *
 * The list used to download EVERY non-archived conversation (10k+ rows
 * in production, 11 serial PostgREST pages) and filter/sort/count in
 * the browser. Now the server returns one keyset page at a time and
 * this module owns the client-side bookkeeping that must stay exact:
 *
 * - the filter definition (status / unread / campaign noise / search),
 *   shared by the server query builder and by realtime merge, so a
 *   realtime update is judged by the same rule the server applied;
 * - the sort order (last_message_at DESC NULLS LAST, id DESC as the
 *   stable tie-break) and the keyset cursor derived from it;
 * - merging realtime updates, resync pages and appended pages into
 *   the loaded window without duplicates, without losing deeper
 *   pages, and preserving object identity for unchanged rows so
 *   React.memo on the list item actually skips renders.
 *
 * Campaign noise rule (preserved from the old client filter): the bot
 * sent the last message AND nobody flagged the thread back to
 * attention (unread_count = 0). Hidden by default; the toggle reveals
 * them. A manually flagged unread thread therefore stays visible.
 */

import type { Conversation, ConversationStatus } from "@/types";

export const CONVERSATION_PAGE_SIZE = 50;

export interface ConversationListFilter {
  status: ConversationStatus | "all";
  unreadOnly: boolean;
  showCampaigns: boolean;
  /** Debounced search term (raw user input; normalised here). */
  search: string;
}

export const DEFAULT_CONVERSATION_FILTER: ConversationListFilter = {
  status: "all",
  unreadOnly: false,
  showCampaigns: false,
  search: "",
};

type CampaignFields = Pick<
  Conversation,
  "last_message_sender_type" | "unread_count"
>;

export function isCampaignNoise(c: CampaignFields): boolean {
  return c.last_message_sender_type === "bot" && c.unread_count === 0;
}

/**
 * PostgREST `or` expression for "NOT campaign noise".
 *
 * `last_message_sender_type.is.null` is load-bearing: in SQL,
 * `NULL <> 'bot'` is not true, so without the is.null arm every
 * conversation that never had a sender stamped (legacy rows, brand
 * new threads) would silently vanish from the default list.
 * Static string — no user input is interpolated.
 */
export const NOT_CAMPAIGN_NOISE_OR =
  "last_message_sender_type.is.null,last_message_sender_type.neq.bot,unread_count.gt.0";

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchPlan {
  /** Sanitised term for name / last-message ilike. */
  textTerm: string;
  /** Digits-only term for phone ilike when the input looks like a phone. */
  phoneTerm: string | null;
}

/**
 * Strip characters that would break a PostgREST `or=(...)` expression
 * (comma, parentheses, quotes) or act as ilike wildcards (`%`, `_`,
 * `*` — PostgREST translates `*` to `%`). Backslash is removed rather
 * than escaped because PostgREST's own escaping rules for embedded
 * or-values are not the same as SQL's; a search term containing a
 * literal backslash simply searches without it.
 */
export function sanitizeSearchTerm(raw: string): string {
  return raw
    .replace(/[,()"%_*\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function searchPlan(raw: string): SearchPlan | null {
  const textTerm = sanitizeSearchTerm(raw);
  if (!textTerm) return null;
  const digits = raw.replace(/\D/g, "");
  // Phone-ish input: mostly digits and phone punctuation, at least 3
  // digits. Stored phones are digit strings (e.g. 5541999998888), so
  // searching the digits matches even when the operator types the
  // formatted "(41) 99999-8888".
  const phoneish = /^[\d\s()+.-]+$/.test(raw.trim()) && digits.length >= 3;
  return { textTerm, phoneTerm: phoneish ? digits : null };
}

/** Client-side mirror of the server search (name / phone / last message). */
export function matchesSearch(c: Conversation, rawSearch: string): boolean {
  const plan = searchPlan(rawSearch);
  if (!plan) return true;
  const q = plan.textTerm.toLowerCase();
  const name = c.contact?.name?.toLowerCase() ?? "";
  const lastMsg = c.last_message_text?.toLowerCase() ?? "";
  if (name.includes(q) || lastMsg.includes(q)) return true;
  const phone = c.contact?.phone ?? "";
  if (phone.toLowerCase().includes(q)) return true;
  if (plan.phoneTerm) {
    return phone.replace(/\D/g, "").includes(plan.phoneTerm);
  }
  return false;
}

export function passesConversationFilter(
  c: Conversation,
  filter: ConversationListFilter,
  opts: { ignoreSearch?: boolean } = {},
): boolean {
  if (c.archived_at) return false;
  if (filter.status !== "all" && c.status !== filter.status) return false;
  if (filter.unreadOnly && c.unread_count <= 0) return false;
  if (!filter.showCampaigns && isCampaignNoise(c)) return false;
  if (!opts.ignoreSearch && !matchesSearch(c, filter.search)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Ordering + keyset cursor
// ---------------------------------------------------------------------------

/**
 * List order: most recent activity first, conversations with no
 * message yet (null last_message_at) sink to the bottom, id DESC as
 * the deterministic tie-break. The server query orders exactly this
 * way (`last_message_at desc nulls last, id desc`); the cursor below
 * is only correct while both sides agree.
 */
export function compareConversations(
  a: Pick<Conversation, "last_message_at" | "id">,
  b: Pick<Conversation, "last_message_at" | "id">,
): number {
  const ta = a.last_message_at ? Date.parse(a.last_message_at) : null;
  const tb = b.last_message_at ? Date.parse(b.last_message_at) : null;
  if (ta === null && tb === null) return b.id.localeCompare(a.id);
  if (ta === null) return 1;
  if (tb === null) return -1;
  if (ta !== tb) return tb - ta;
  return b.id.localeCompare(a.id);
}

export function sortConversations(items: Conversation[]): Conversation[] {
  return [...items].sort(compareConversations);
}

export interface ConversationCursor {
  lastMessageAt: string | null;
  id: string;
}

export function cursorFromConversation(
  c: Pick<Conversation, "last_message_at" | "id">,
): ConversationCursor {
  return { lastMessageAt: c.last_message_at ?? null, id: c.id };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Keyset condition for "rows strictly after the cursor" as a
 * PostgREST `or` expression:
 *
 *   last_message_at < ts
 *   OR (last_message_at = ts AND id < cursorId)
 *   OR last_message_at IS NULL          -- nulls sort last
 *
 * When the cursor itself is in the null tail, only null rows with a
 * smaller id remain.
 *
 * Values come from DB rows, but they are still validated against
 * strict UUID / ISO-timestamp shapes before interpolation — anything
 * else returns null and the caller must not paginate with it.
 */
export function conversationCursorOrFilter(
  cursor: ConversationCursor,
): string | null {
  if (!UUID_RE.test(cursor.id)) return null;
  if (cursor.lastMessageAt === null) {
    return `and(last_message_at.is.null,id.lt."${cursor.id}")`;
  }
  if (!ISO_TS_RE.test(cursor.lastMessageAt)) return null;
  const ts = cursor.lastMessageAt;
  return [
    `last_message_at.lt."${ts}"`,
    `and(last_message_at.eq."${ts}",id.lt."${cursor.id}")`,
    "last_message_at.is.null",
  ].join(",");
}

/** True when `c` sorts at or before the cursor position (loaded window). */
export function sortsWithinCursor(
  c: Pick<Conversation, "last_message_at" | "id">,
  cursor: ConversationCursor | null,
): boolean {
  if (!cursor) return true;
  return (
    compareConversations(c, {
      last_message_at: cursor.lastMessageAt ?? undefined,
      id: cursor.id,
    }) <= 0
  );
}

// ---------------------------------------------------------------------------
// Identity preservation (React.memo)
// ---------------------------------------------------------------------------

const CONVERSATION_FIELDS = [
  "id",
  "user_id",
  "contact_id",
  "status",
  "assigned_agent_id",
  "last_message_text",
  "last_message_at",
  "last_message_sender_type",
  "unread_count",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

const CONTACT_FIELDS = [
  "id",
  "user_id",
  "phone",
  "name",
  "email",
  "company",
  "avatar_url",
  "created_at",
  "updated_at",
] as const;

export function shallowEqualConversation(
  a: Conversation,
  b: Conversation,
): boolean {
  for (const f of CONVERSATION_FIELDS) {
    if ((a[f] ?? null) !== (b[f] ?? null)) return false;
  }
  const ca = a.contact;
  const cb = b.contact;
  if (!ca || !cb) return ca === cb;
  for (const f of CONTACT_FIELDS) {
    if ((ca[f] ?? null) !== (cb[f] ?? null)) return false;
  }
  return true;
}

/** Keep the existing object reference when nothing actually changed. */
function reuseIfEqual(
  existing: Conversation | undefined,
  next: Conversation,
): Conversation {
  return existing && shallowEqualConversation(existing, next)
    ? existing
    : next;
}

// ---------------------------------------------------------------------------
// Merging pages and realtime updates into the loaded window
// ---------------------------------------------------------------------------

export type ConversationListUpdate =
  /** Full conversation row from realtime (never carries `contact`). */
  | { kind: "row"; row: Conversation }
  /** Preview patch derived from a realtime message INSERT. */
  | {
      kind: "preview";
      id: string;
      lastMessageText: string;
      lastMessageAt: string;
      senderType: Conversation["last_message_sender_type"];
      incrementUnread: boolean;
    }
  /** Row fetched with its contact joined (hydrate / deep-link). */
  | { kind: "hydrated"; conversation: Conversation }
  /** Local optimistic mutation (status, assign, unread toggle, …). */
  | { kind: "patch"; id: string; patch: Partial<Conversation> }
  | { kind: "delete"; id: string };

export interface MergeOptions {
  filter: ConversationListFilter;
  /** Whether more pages exist beyond the loaded window. */
  hasMore: boolean;
  /** Deepest fetched cursor; realtime inserts must sort within it. */
  cursor: ConversationCursor | null;
  /**
   * Conversation injected by deep-link / archive-undo that may not
   * pass the current filter. Kept visible while pinned so the open
   * thread's row does not vanish under the operator.
   */
  pinnedId?: string | null;
  /** Open conversation: its unread badge is suppressed in the list. */
  activeId?: string | null;
}

export interface MergeResult {
  items: Conversation[];
  /** Unknown conversations worth fetching (with contact) to insert. */
  hydrateIds: string[];
}

export function mergeConversationUpdates(
  items: Conversation[],
  updates: ConversationListUpdate[],
  opts: MergeOptions,
): MergeResult {
  const { filter, hasMore, cursor, pinnedId, activeId } = opts;
  let next = items;
  let changed = false;
  const hydrateIds: string[] = [];

  const replace = (index: number, conv: Conversation | null) => {
    if (next === items) next = [...items];
    if (conv === null) next.splice(index, 1);
    else next[index] = conv;
    changed = true;
  };
  const insert = (conv: Conversation) => {
    if (next === items) next = [...items];
    next.push(conv);
    changed = true;
  };
  const queueHydrate = (id: string) => {
    if (!hydrateIds.includes(id)) hydrateIds.push(id);
  };
  // An unknown conversation only joins the loaded window when it
  // would sort inside the pages already fetched (or everything is
  // loaded). One that belongs to a deeper page is left for the
  // cursor fetch — inserting it here would either duplicate it later
  // or, worse, move the effective window past rows never fetched.
  const withinWindow = (c: Conversation) =>
    !hasMore || sortsWithinCursor(c, cursor);

  for (const update of updates) {
    if (update.kind === "delete") {
      const idx = next.findIndex((c) => c.id === update.id);
      if (idx >= 0) replace(idx, null);
      continue;
    }

    if (update.kind === "row") {
      const row = update.row;
      const idx = next.findIndex((c) => c.id === row.id);
      if (idx >= 0) {
        const existing = next[idx];
        const merged: Conversation = {
          ...existing,
          ...row,
          contact: existing.contact,
          unread_count:
            activeId === row.id ? 0 : (row.unread_count ?? 0),
        };
        if (
          pinnedId !== row.id &&
          !passesConversationFilter(merged, filter)
        ) {
          replace(idx, null);
        } else {
          const reused = reuseIfEqual(existing, merged);
          if (reused !== existing) replace(idx, reused);
        }
      } else if (
        // Judge with what the row alone can tell us; search needs the
        // contact, which the hydrate fetch provides. Campaign-noise
        // rows under the hidden toggle never hydrate at all — a
        // broadcast blast must not turn into hundreds of fetches.
        passesConversationFilter(row, filter, { ignoreSearch: true }) &&
        withinWindow(row)
      ) {
        queueHydrate(row.id);
      }
      continue;
    }

    if (update.kind === "preview") {
      const idx = next.findIndex((c) => c.id === update.id);
      if (idx >= 0) {
        const existing = next[idx];
        const merged: Conversation = {
          ...existing,
          last_message_text: update.lastMessageText,
          last_message_at: update.lastMessageAt,
          last_message_sender_type: update.senderType,
          unread_count:
            activeId === update.id
              ? 0
              : existing.unread_count + (update.incrementUnread ? 1 : 0),
        };
        if (
          pinnedId !== update.id &&
          !passesConversationFilter(merged, filter)
        ) {
          replace(idx, null);
        } else {
          const reused = reuseIfEqual(existing, merged);
          if (reused !== existing) replace(idx, reused);
        }
      } else if (update.senderType !== "bot") {
        // First sight of this conversation. Bot previews are left to
        // the conversation-row event that follows (it carries the
        // authoritative unread_count for the campaign-noise rule);
        // customer/agent previews hydrate immediately.
        queueHydrate(update.id);
      }
      continue;
    }

    if (update.kind === "hydrated") {
      const conv = update.conversation;
      const idx = next.findIndex((c) => c.id === conv.id);
      if (idx >= 0) {
        const existing = next[idx];
        // Only backfill the contact: a realtime update may have
        // patched fresher fields while the fetch was in flight.
        if (!existing.contact && conv.contact) {
          replace(idx, { ...existing, contact: conv.contact });
        }
      } else if (
        (pinnedId === conv.id ||
          passesConversationFilter(conv, filter)) &&
        withinWindow(conv)
      ) {
        insert(
          activeId === conv.id && conv.unread_count > 0
            ? { ...conv, unread_count: 0 }
            : conv,
        );
      }
      continue;
    }

    // patch (local optimistic mutation)
    const idx = next.findIndex((c) => c.id === update.id);
    if (idx < 0) continue;
    const existing = next[idx];
    const merged: Conversation = { ...existing, ...update.patch };
    if (
      pinnedId !== update.id &&
      !passesConversationFilter(merged, filter)
    ) {
      replace(idx, null);
    } else {
      const reused = reuseIfEqual(existing, merged);
      if (reused !== existing) replace(idx, reused);
    }
  }

  if (!changed) return { items, hydrateIds };
  return { items: sortConversations(next), hydrateIds };
}

/**
 * Merge a freshly fetched first page (resync) into the loaded
 * window. Deeper pages the operator already scrolled through are
 * kept; rows that sort inside the fetched page's range but are no
 * longer in it have left the filter (archived / status flip / read)
 * and are dropped. When the fetched page is the complete filtered
 * set (`fetchedHasMore` false), anything not in it is dropped.
 * The pinned deep-link row always survives.
 */
export function mergeResyncPage(
  items: Conversation[],
  fetchedPage: Conversation[],
  opts: {
    filter: ConversationListFilter;
    fetchedHasMore: boolean;
    pinnedId?: string | null;
  },
): Conversation[] {
  const byId = new Map(items.map((c) => [c.id, c]));
  const fetchedIds = new Set(fetchedPage.map((c) => c.id));
  const lastFetched = fetchedPage[fetchedPage.length - 1];

  const result: Conversation[] = fetchedPage.map((row) =>
    reuseIfEqual(byId.get(row.id), row),
  );

  for (const existing of items) {
    if (fetchedIds.has(existing.id)) continue;
    if (opts.pinnedId === existing.id) {
      result.push(existing);
      continue;
    }
    if (!opts.fetchedHasMore || !lastFetched) continue;
    // Keep only rows that belong to deeper pages than the one just
    // fetched, and that still pass the filter per their known fields.
    const belongsDeeper = compareConversations(existing, lastFetched) > 0;
    if (belongsDeeper && passesConversationFilter(existing, opts.filter)) {
      result.push(existing);
    }
  }

  return sortConversations(result);
}

/** Append a fetched next page, de-duplicated by id. */
export function appendConversationPage(
  items: Conversation[],
  fetchedPage: Conversation[],
): Conversation[] {
  const byId = new Map(items.map((c) => [c.id, c]));
  let changed = false;
  const result = [...items];
  for (const row of fetchedPage) {
    const existing = byId.get(row.id);
    if (!existing) {
      result.push(row);
      byId.set(row.id, row);
      changed = true;
    } else {
      const reused = reuseIfEqual(existing, row);
      if (reused !== existing) {
        result[result.findIndex((c) => c.id === row.id)] = reused;
        byId.set(row.id, reused);
        changed = true;
      }
    }
  }
  return changed ? sortConversations(result) : items;
}

/** Insert or replace a conversation regardless of the filter (deep-link). */
export function upsertConversation(
  items: Conversation[],
  conv: Conversation,
): Conversation[] {
  const idx = items.findIndex((c) => c.id === conv.id);
  if (idx >= 0) {
    const reused = reuseIfEqual(items[idx], conv);
    if (reused === items[idx]) return items;
    const next = [...items];
    next[idx] = reused;
    return sortConversations(next);
  }
  return sortConversations([...items, conv]);
}
