/**
 * Pure logic for the paginated message thread.
 *
 * The thread used to select the whole conversation ascending, which
 * PostgREST silently capped at the OLDEST 1000 messages — long
 * threads showed their beginning and never their end. Now it loads
 * the LATEST page (created_at DESC, id DESC tie-break, reversed for
 * display) and pages backwards with a keyset cursor when the
 * operator asks for earlier messages.
 */

import type { Message } from "@/types";

export const MESSAGE_PAGE_SIZE = 100;

export function compareMessages(a: Message, b: Message): number {
  const ta = Date.parse(a.created_at);
  const tb = Date.parse(b.created_at);
  if (ta !== tb) return ta - tb;
  return a.id.localeCompare(b.id);
}

export interface MessageCursor {
  createdAt: string;
  id: string;
}

export function cursorFromMessage(m: Message): MessageCursor {
  return { createdAt: m.created_at, id: m.id };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Keyset condition for "messages strictly before the cursor" as a
 * PostgREST `or` expression. Values come from DB rows and are
 * validated before interpolation; anything malformed returns null.
 * (Optimistic `temp-` ids never reach here — callers cursor from the
 * oldest real message.)
 */
export function messageCursorOrFilter(cursor: MessageCursor): string | null {
  if (!UUID_RE.test(cursor.id)) return null;
  if (!ISO_TS_RE.test(cursor.createdAt)) return null;
  return [
    `created_at.lt."${cursor.createdAt}"`,
    `and(created_at.eq."${cursor.createdAt}",id.lt."${cursor.id}")`,
  ].join(",");
}

/**
 * Split a DESC-ordered fetch of `pageSize + 1` rows into the display
 * page (ascending) plus whether an older page exists.
 */
export function splitMessagePage(
  rowsDesc: Message[],
  pageSize: number = MESSAGE_PAGE_SIZE,
): { messages: Message[]; hasOlder: boolean } {
  const hasOlder = rowsDesc.length > pageSize;
  const messages = rowsDesc.slice(0, pageSize).reverse();
  return { messages, hasOlder };
}

const MESSAGE_FIELDS = [
  "id",
  "conversation_id",
  "sender_type",
  "sender_id",
  "content_type",
  "content_text",
  "media_url",
  "template_name",
  "message_id",
  "status",
  "created_at",
  "reply_to_message_id",
  "interactive_reply_id",
] as const;

function shallowEqualMessage(a: Message, b: Message): boolean {
  for (const f of MESSAGE_FIELDS) {
    if ((a[f] ?? null) !== (b[f] ?? null)) return false;
  }
  return (
    JSON.stringify(a.template_buttons ?? null) ===
    JSON.stringify(b.template_buttons ?? null)
  );
}

/**
 * Union-merge fetched messages into the loaded thread (latest page
 * on resync, older page on "carregar anteriores"). Fetched rows win
 * on id collision (status flips), unchanged rows keep their object
 * identity for React.memo, and optimistic `temp-` bubbles created
 * before the fetch started are dropped — the real row is in the
 * fetched page (or the send failed and realtime will not resurrect
 * it). Temps created during the fetch are kept.
 */
export function mergeMessages(
  existing: Message[],
  fetched: Message[],
  opts: { dropTempBefore?: number } = {},
): Message[] {
  const byId = new Map<string, Message>();
  for (const m of existing) {
    if (
      opts.dropTempBefore !== undefined &&
      m.id.startsWith("temp-") &&
      Date.parse(m.created_at) < opts.dropTempBefore
    ) {
      continue;
    }
    byId.set(m.id, m);
  }
  for (const row of fetched) {
    const prev = byId.get(row.id);
    byId.set(
      row.id,
      prev && shallowEqualMessage(prev, row) ? prev : row,
    );
  }
  return [...byId.values()].sort(compareMessages);
}
