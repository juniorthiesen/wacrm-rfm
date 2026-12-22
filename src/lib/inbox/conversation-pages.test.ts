import { describe, expect, it } from "vitest";
import type { Conversation } from "@/types";
import {
  appendConversationPage,
  compareConversations,
  conversationCursorOrFilter,
  cursorFromConversation,
  DEFAULT_CONVERSATION_FILTER,
  isCampaignNoise,
  matchesSearch,
  mergeConversationUpdates,
  mergeResyncPage,
  passesConversationFilter,
  sanitizeSearchTerm,
  searchPlan,
  sortConversations,
  upsertConversation,
  type ConversationListFilter,
} from "./conversation-pages";

let seq = 0;
function conv(partial: Partial<Conversation> = {}): Conversation {
  seq += 1;
  const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  return {
    id,
    user_id: "user-1",
    contact_id: `contact-${seq}`,
    status: "open",
    last_message_text: "oi",
    last_message_at: "2026-12-22T10:00:00.000Z",
    last_message_sender_type: "customer",
    unread_count: 0,
    archived_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-22T10:00:00.000Z",
    contact: {
      id: `contact-${seq}`,
      user_id: "user-1",
      phone: "5541999998888",
      name: "Maria Silva",
      created_at: "2026-12-01T10:00:00.000Z",
      updated_at: "2026-12-01T10:00:00.000Z",
    },
    ...partial,
  };
}

const filter = (
  partial: Partial<ConversationListFilter> = {},
): ConversationListFilter => ({ ...DEFAULT_CONVERSATION_FILTER, ...partial });

describe("campaign noise rule", () => {
  it("is bot-last-message with zero unread", () => {
    expect(
      isCampaignNoise({ last_message_sender_type: "bot", unread_count: 0 }),
    ).toBe(true);
    expect(
      isCampaignNoise({ last_message_sender_type: "bot", unread_count: 1 }),
    ).toBe(false);
    expect(
      isCampaignNoise({
        last_message_sender_type: "customer",
        unread_count: 0,
      }),
    ).toBe(false);
    expect(
      isCampaignNoise({ last_message_sender_type: undefined, unread_count: 0 }),
    ).toBe(false);
  });

  it("hidden by default, revealed by the toggle, manual unread stays", () => {
    const noise = conv({ last_message_sender_type: "bot", unread_count: 0 });
    const flagged = conv({ last_message_sender_type: "bot", unread_count: 1 });
    expect(passesConversationFilter(noise, filter())).toBe(false);
    expect(passesConversationFilter(noise, filter({ showCampaigns: true }))).toBe(true);
    expect(passesConversationFilter(flagged, filter())).toBe(true);
  });
});

describe("passesConversationFilter", () => {
  it("excludes archived, wrong status and read threads", () => {
    expect(
      passesConversationFilter(
        conv({ archived_at: "2026-12-22T11:00:00.000Z" }),
        filter(),
      ),
    ).toBe(false);
    expect(
      passesConversationFilter(conv({ status: "closed" }), filter({ status: "open" })),
    ).toBe(false);
    expect(
      passesConversationFilter(conv({ unread_count: 0 }), filter({ unreadOnly: true })),
    ).toBe(false);
    expect(
      passesConversationFilter(conv({ unread_count: 2 }), filter({ unreadOnly: true })),
    ).toBe(true);
  });
});

describe("search", () => {
  it("matches name, phone digits and last message", () => {
    const c = conv({ last_message_text: "quero o kit preto" });
    expect(matchesSearch(c, "maria")).toBe(true);
    expect(matchesSearch(c, "(41) 99999-8888")).toBe(true);
    expect(matchesSearch(c, "99999")).toBe(true);
    expect(matchesSearch(c, "kit preto")).toBe(true);
    expect(matchesSearch(c, "joão")).toBe(false);
    expect(matchesSearch(c, "")).toBe(true);
  });

  it("sanitizes PostgREST delimiters and ilike wildcards", () => {
    expect(sanitizeSearchTerm('a,b(c)"d%e_f*g\\h')).toBe("a b c d e f g h");
    expect(searchPlan("   ")).toBeNull();
    expect(searchPlan("(41) 99999-8888")?.phoneTerm).toBe("41999998888");
    expect(searchPlan("maria 41")?.phoneTerm).toBeNull();
  });
});

describe("ordering and cursor", () => {
  it("sorts last_message_at desc, nulls last, id desc tie-break", () => {
    const older = conv({ last_message_at: "2026-12-21T10:00:00.000Z" });
    const newer = conv({ last_message_at: "2026-12-22T10:00:00.000Z" });
    const noMsg = conv({ last_message_at: undefined });
    const tieA = conv({
      id: "00000000-0000-4000-8000-00000000000a",
      last_message_at: "2026-12-22T10:00:00.000Z",
    });
    const tieB = conv({
      id: "00000000-0000-4000-8000-00000000000b",
      last_message_at: "2026-12-22T10:00:00.000Z",
    });
    const sorted = sortConversations([noMsg, older, tieA, newer, tieB]);
    expect(sorted[sorted.length - 1]).toBe(noMsg);
    expect(sorted.indexOf(older)).toBeGreaterThan(sorted.indexOf(newer));
    expect(compareConversations(tieB, tieA)).toBeLessThan(0);
  });

  it("builds the keyset or-filter, including the null tail", () => {
    const c = conv({ last_message_at: "2026-12-22T10:00:00.000Z" });
    expect(conversationCursorOrFilter(cursorFromConversation(c))).toBe(
      `last_message_at.lt."2026-12-22T10:00:00.000Z",and(last_message_at.eq."2026-12-22T10:00:00.000Z",id.lt."${c.id}"),last_message_at.is.null`,
    );
    const nullCursor = { lastMessageAt: null, id: c.id };
    expect(conversationCursorOrFilter(nullCursor)).toBe(
      `and(last_message_at.is.null,id.lt."${c.id}")`,
    );
  });

  it("refuses malformed cursor values instead of interpolating them", () => {
    expect(
      conversationCursorOrFilter({ lastMessageAt: null, id: 'x"),or(1' }),
    ).toBeNull();
    expect(
      conversationCursorOrFilter({
        lastMessageAt: '2026-12-22"),or(status.eq.open',
        id: "00000000-0000-4000-8000-000000000001",
      }),
    ).toBeNull();
  });
});

describe("mergeConversationUpdates", () => {
  const baseOpts = {
    filter: filter(),
    hasMore: true,
    cursor: null,
  };

  it("patches a known row, preserves contact, suppresses active unread", () => {
    const existing = conv({ unread_count: 1 });
    const row: Conversation = {
      ...existing,
      contact: undefined,
      unread_count: 5,
      last_message_text: "nova",
      last_message_at: "2026-12-22T12:00:00.000Z",
    };
    const { items, hydrateIds } = mergeConversationUpdates(
      [existing],
      [{ kind: "row", row }],
      { ...baseOpts, activeId: existing.id },
    );
    expect(hydrateIds).toEqual([]);
    expect(items[0].contact).toBe(existing.contact);
    expect(items[0].unread_count).toBe(0);
    expect(items[0].last_message_text).toBe("nova");
  });

  it("keeps object identity when a row update changes nothing", () => {
    const existing = conv();
    const row: Conversation = { ...existing, contact: undefined };
    const { items } = mergeConversationUpdates(
      [existing],
      [{ kind: "row", row }],
      baseOpts,
    );
    expect(items[0]).toBe(existing);
  });

  it("removes rows that leave the filter and keeps the pinned row", () => {
    const a = conv();
    const b = conv();
    const closedA: Conversation = { ...a, contact: undefined, status: "closed" };
    const closedB: Conversation = { ...b, contact: undefined, status: "closed" };
    const { items } = mergeConversationUpdates(
      [a, b],
      [
        { kind: "row", row: closedA },
        { kind: "row", row: closedB },
      ],
      { ...baseOpts, filter: filter({ status: "open" }), pinnedId: b.id },
    );
    expect(items.map((c) => c.id)).toEqual([b.id]);
    expect(items[0].status).toBe("closed");
  });

  it("queues hydrate only for unknown rows inside the loaded window", () => {
    const loaded = conv({ last_message_at: "2026-12-22T10:00:00.000Z" });
    const cursor = cursorFromConversation(loaded);
    const newerUnknown = conv({
      contact: undefined,
      last_message_at: "2026-12-22T11:00:00.000Z",
    });
    const deeperUnknown = conv({
      contact: undefined,
      last_message_at: "2026-12-20T10:00:00.000Z",
    });
    const noiseUnknown = conv({
      contact: undefined,
      last_message_sender_type: "bot",
      unread_count: 0,
      last_message_at: "2026-12-22T12:00:00.000Z",
    });
    const { items, hydrateIds } = mergeConversationUpdates(
      [loaded],
      [
        { kind: "row", row: newerUnknown },
        { kind: "row", row: deeperUnknown },
        { kind: "row", row: noiseUnknown },
      ],
      { ...baseOpts, cursor },
    );
    expect(items).toEqual([loaded]);
    expect(hydrateIds).toEqual([newerUnknown.id]);
  });

  it("inserts hydrated rows that pass the full filter, rejects others", () => {
    const loaded = conv({ last_message_at: "2026-12-22T10:00:00.000Z" });
    const match = conv({ last_message_at: "2026-12-22T11:00:00.000Z" });
    const noMatch = conv({
      last_message_at: "2026-12-22T11:30:00.000Z",
      contact: {
        id: "contact-x",
        user_id: "user-1",
        phone: "5511888887777",
        name: "João Souza",
        created_at: "2026-12-01T10:00:00.000Z",
        updated_at: "2026-12-01T10:00:00.000Z",
      },
      last_message_text: "bom dia",
    });
    const { items } = mergeConversationUpdates(
      [loaded],
      [
        { kind: "hydrated", conversation: match },
        { kind: "hydrated", conversation: noMatch },
      ],
      { ...baseOpts, filter: filter({ search: "maria" }) },
    );
    expect(items.map((c) => c.id)).toEqual([match.id, loaded.id]);
  });

  it("preview patch increments unread for customer, removes campaign noise", () => {
    const a = conv({ unread_count: 1 });
    const b = conv({ unread_count: 0 });
    const { items } = mergeConversationUpdates(
      [a, b],
      [
        {
          kind: "preview",
          id: a.id,
          lastMessageText: "oi de novo",
          lastMessageAt: "2026-12-22T12:00:00.000Z",
          senderType: "customer",
          incrementUnread: true,
        },
        {
          kind: "preview",
          id: b.id,
          lastMessageText: "[template:promo]",
          lastMessageAt: "2026-12-22T12:01:00.000Z",
          senderType: "bot",
          incrementUnread: false,
        },
      ],
      baseOpts,
    );
    expect(items.map((c) => c.id)).toEqual([a.id]);
    expect(items[0].unread_count).toBe(2);
  });

  it("unknown bot preview does not hydrate; customer preview does", () => {
    const { hydrateIds } = mergeConversationUpdates(
      [],
      [
        {
          kind: "preview",
          id: "00000000-0000-4000-8000-000000000101",
          lastMessageText: "promo",
          lastMessageAt: "2026-12-22T12:00:00.000Z",
          senderType: "bot",
          incrementUnread: false,
        },
        {
          kind: "preview",
          id: "00000000-0000-4000-8000-000000000102",
          lastMessageText: "oi",
          lastMessageAt: "2026-12-22T12:00:00.000Z",
          senderType: "customer",
          incrementUnread: true,
        },
      ],
      baseOpts,
    );
    expect(hydrateIds).toEqual(["00000000-0000-4000-8000-000000000102"]);
  });

  it("local patch re-evaluates membership (mark read in unread filter)", () => {
    const a = conv({ unread_count: 3 });
    const { items } = mergeConversationUpdates(
      [a],
      [{ kind: "patch", id: a.id, patch: { unread_count: 0 } }],
      { ...baseOpts, filter: filter({ unreadOnly: true }) },
    );
    expect(items).toEqual([]);
  });

  it("delete removes the row", () => {
    const a = conv();
    const { items } = mergeConversationUpdates(
      [a],
      [{ kind: "delete", id: a.id }],
      baseOpts,
    );
    expect(items).toEqual([]);
  });
});

describe("mergeResyncPage", () => {
  it("keeps deeper pages, drops rows that left the filter in range", () => {
    const top = conv({ last_message_at: "2026-12-22T12:00:00.000Z" });
    const leftFilter = conv({ last_message_at: "2026-12-22T11:00:00.000Z" });
    const pageEnd = conv({ last_message_at: "2026-12-22T10:00:00.000Z" });
    const deeper = conv({ last_message_at: "2026-12-21T10:00:00.000Z" });
    const items = [top, leftFilter, pageEnd, deeper];
    const fetched = [{ ...top }, { ...pageEnd }];
    const merged = mergeResyncPage(items, fetched, {
      filter: filter(),
      fetchedHasMore: true,
    });
    expect(merged.map((c) => c.id)).toEqual([top.id, pageEnd.id, deeper.id]);
    // Unchanged rows keep identity for React.memo.
    expect(merged[0]).toBe(top);
    expect(merged[2]).toBe(deeper);
  });

  it("complete fetched set drops everything else except the pinned row", () => {
    const top = conv({ last_message_at: "2026-12-22T12:00:00.000Z" });
    const pinned = conv({
      status: "closed",
      last_message_at: "2026-12-20T10:00:00.000Z",
    });
    const stale = conv({ last_message_at: "2026-12-19T10:00:00.000Z" });
    const merged = mergeResyncPage([top, pinned, stale], [{ ...top }], {
      filter: filter({ status: "open" }),
      fetchedHasMore: false,
      pinnedId: pinned.id,
    });
    expect(merged.map((c) => c.id)).toEqual([top.id, pinned.id]);
  });
});

describe("appendConversationPage / upsertConversation", () => {
  it("appends without duplicates and keeps order", () => {
    const a = conv({ last_message_at: "2026-12-22T12:00:00.000Z" });
    const b = conv({ last_message_at: "2026-12-22T11:00:00.000Z" });
    const c = conv({ last_message_at: "2026-12-22T10:00:00.000Z" });
    const merged = appendConversationPage([a, b], [{ ...b }, c]);
    expect(merged.map((x) => x.id)).toEqual([a.id, b.id, c.id]);
    expect(merged[1]).toBe(b);
  });

  it("upserts a deep-linked conversation outside the filter", () => {
    const a = conv({ last_message_at: "2026-12-22T12:00:00.000Z" });
    const deep = conv({
      status: "closed",
      last_message_at: "2026-12-18T10:00:00.000Z",
    });
    const merged = upsertConversation([a], deep);
    expect(merged.map((x) => x.id)).toEqual([a.id, deep.id]);
  });
});
