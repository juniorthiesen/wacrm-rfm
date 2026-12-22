/**
 * Server-side queries for the paginated inbox list.
 *
 * One keyset page (~50 rows) with the status / unread / campaign /
 * search filters applied in Postgres, plus exact head counts for the
 * filter chips. This replaces the old "download every conversation
 * with `select *, contact:contacts(*)` and filter in the browser"
 * path (10k+ rows, 11 serial requests in production).
 *
 * No RPC and no dependency on migration 060: the queries are correct
 * on the pre-060 schema, the migration only adds indexes that make
 * them cheaper. Deploy order vs 059/060 therefore does not matter
 * for correctness.
 */

import type { createClient } from "@/lib/supabase/client";
import type { Conversation, ConversationStatus } from "@/types";
import {
  CONVERSATION_PAGE_SIZE,
  conversationCursorOrFilter,
  cursorFromConversation,
  NOT_CAMPAIGN_NOISE_OR,
  searchPlan,
  sortConversations,
  type ConversationCursor,
  type ConversationListFilter,
} from "./conversation-pages";

type SupabaseClient = ReturnType<typeof createClient>;

/**
 * Lean select: only the columns the list, thread header and contact
 * sidebar actually read. `contacts!inner` (not a left join) so the
 * search stream can filter on contact name/phone; every conversation
 * has a contact by FK, so inner vs left changes nothing else.
 */
export const CONVERSATION_SELECT =
  "id,user_id,contact_id,status,assigned_agent_id,last_message_text,last_message_at,last_message_sender_type,unread_count,archived_at,created_at,updated_at,contacts!inner(id,user_id,phone,name,email,company,avatar_url,created_at,updated_at)";

interface RawConversationRow extends Omit<Conversation, "contact"> {
  contacts: Conversation["contact"] | null;
}

function mapRow(row: RawConversationRow): Conversation {
  const { contacts, ...rest } = row;
  return { ...rest, contact: contacts ?? undefined };
}

function basePageQuery(
  supabase: SupabaseClient,
  filter: ConversationListFilter,
  cursor: ConversationCursor | null,
) {
  let query = supabase
    .from("conversations")
    .select(CONVERSATION_SELECT)
    .is("archived_at", null);
  if (filter.status !== "all") query = query.eq("status", filter.status);
  if (filter.unreadOnly) query = query.gt("unread_count", 0);
  if (!filter.showCampaigns) query = query.or(NOT_CAMPAIGN_NOISE_OR);
  if (cursor) {
    const cursorOr = conversationCursorOrFilter(cursor);
    if (!cursorOr) throw new Error("Invalid conversation cursor");
    query = query.or(cursorOr);
  }
  return query;
}

export interface ConversationPage {
  rows: Conversation[];
  hasMore: boolean;
  nextCursor: ConversationCursor | null;
}

/**
 * Fetch one page after `cursor` (null = first page).
 *
 * Search runs as two keyset streams merged client-side — contact
 * name/phone (embedded filter) and last-message text — because a
 * single PostgREST `or` cannot span the embedded resource and the
 * parent table reliably. Each stream fetches pageSize+1 rows after
 * the same cursor; the union's top pageSize+1 is guaranteed to be
 * inside those two windows, so the merged page and its cursor are
 * exact. Non-search fetches are a single stream.
 */
export async function fetchConversationPage(
  supabase: SupabaseClient,
  filter: ConversationListFilter,
  cursor: ConversationCursor | null,
  pageSize: number = CONVERSATION_PAGE_SIZE,
): Promise<ConversationPage> {
  const plan = searchPlan(filter.search);
  const orderAndLimit = <
    Q extends {
      order: (
        column: string,
        options: { ascending: boolean; nullsFirst?: boolean },
      ) => Q;
      limit: (count: number) => PromiseLike<{
        data: unknown;
        error: { message: string } | null;
      }>;
    },
  >(
    query: Q,
  ) =>
    query
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .limit(pageSize + 1);

  const streams = plan
    ? [
        orderAndLimit(
          basePageQuery(supabase, filter, cursor).or(
            `name.ilike."*${plan.textTerm}*",phone.ilike."*${
              plan.phoneTerm ?? plan.textTerm
            }*"`,
            { referencedTable: "contacts" },
          ),
        ),
        orderAndLimit(
          basePageQuery(supabase, filter, cursor).ilike(
            "last_message_text",
            `%${plan.textTerm}%`,
          ),
        ),
      ]
    : [orderAndLimit(basePageQuery(supabase, filter, cursor))];

  const results = await Promise.all(streams);
  const byId = new Map<string, Conversation>();
  for (const { data, error } of results) {
    if (error) throw new Error(error.message);
    for (const raw of (data ?? []) as RawConversationRow[]) {
      const row = mapRow(raw);
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
  }

  const merged = sortConversations([...byId.values()]);
  const hasMore = merged.length > pageSize;
  const rows = merged.slice(0, pageSize);
  return {
    rows,
    hasMore,
    nextCursor:
      rows.length > 0 ? cursorFromConversation(rows[rows.length - 1]) : cursor,
  };
}

export interface ConversationCounts {
  all: number;
  open: number;
  pending: number;
  closed: number;
  /** Campaign-noise threads currently hidden (the chip badge). */
  hiddenCampaigns: number;
}

/**
 * Chip counters via exact head counts — no rows transferred.
 *
 * Semantics preserved from the old client counts: status counts
 * respect the campaigns toggle (hidden noise is excluded unless the
 * toggle reveals it) and ignore search / unread-only, which are
 * view filters, not inbox totals. The unread chip has its own
 * single source (useTotalUnread) shared with the sidebar badge.
 */
export async function fetchConversationCounts(
  supabase: SupabaseClient,
  showCampaigns: boolean,
): Promise<ConversationCounts> {
  const countWhere = async (
    apply: (
      query: ReturnType<typeof countBase>,
    ) => ReturnType<typeof countBase>,
  ): Promise<number> => {
    const { count, error } = await apply(countBase());
    if (error) throw new Error(error.message);
    return count ?? 0;
  };
  const countBase = () =>
    supabase
      .from("conversations")
      .select("id", { count: "exact", head: true })
      .is("archived_at", null);

  const statusCount = (status: ConversationStatus | "all") =>
    countWhere((query) => {
      let q = query;
      if (!showCampaigns) q = q.or(NOT_CAMPAIGN_NOISE_OR);
      if (status !== "all") q = q.eq("status", status);
      return q;
    });

  const [all, open, pending, closed, hiddenCampaigns] = await Promise.all([
    statusCount("all"),
    statusCount("open"),
    statusCount("pending"),
    statusCount("closed"),
    countWhere((query) =>
      query.eq("last_message_sender_type", "bot").eq("unread_count", 0),
    ),
  ]);

  return { all, open, pending, closed, hiddenCampaigns };
}

/** Single conversation with contact joined (deep-link / hydrate). */
export async function fetchConversationById(
  supabase: SupabaseClient,
  id: string,
): Promise<Conversation | null> {
  const { data, error } = await supabase
    .from("conversations")
    .select(CONVERSATION_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return mapRow(data as unknown as RawConversationRow);
}
