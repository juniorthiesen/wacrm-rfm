import { describe, expect, it } from "vitest";
import type { Message } from "@/types";
import {
  cursorFromMessage,
  mergeMessages,
  messageCursorOrFilter,
  splitMessagePage,
} from "./thread-pages";

function msg(partial: Partial<Message> = {}): Message {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    conversation_id: "conv-1",
    sender_type: "customer",
    content_type: "text",
    content_text: "oi",
    status: "read",
    created_at: "2026-12-22T10:00:00.000Z",
    ...partial,
  };
}

describe("splitMessagePage", () => {
  it("reverses a DESC fetch to ascending and reports hasOlder", () => {
    const rowsDesc = [
      msg({ id: "00000000-0000-4000-8000-000000000003", created_at: "2026-12-22T10:02:00.000Z" }),
      msg({ id: "00000000-0000-4000-8000-000000000002", created_at: "2026-12-22T10:01:00.000Z" }),
      msg({ id: "00000000-0000-4000-8000-000000000001", created_at: "2026-12-22T10:00:00.000Z" }),
    ];
    const page = splitMessagePage(rowsDesc, 2);
    expect(page.hasOlder).toBe(true);
    expect(page.messages.map((m) => m.id)).toEqual([
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000003",
    ]);
    const exact = splitMessagePage(rowsDesc.slice(0, 2), 2);
    expect(exact.hasOlder).toBe(false);
  });
});

describe("messageCursorOrFilter", () => {
  it("builds the strictly-before keyset condition", () => {
    const m = msg();
    expect(messageCursorOrFilter(cursorFromMessage(m))).toBe(
      `created_at.lt."2026-12-22T10:00:00.000Z",and(created_at.eq."2026-12-22T10:00:00.000Z",id.lt."${m.id}")`,
    );
  });

  it("rejects temp ids and malformed timestamps", () => {
    expect(
      messageCursorOrFilter({ createdAt: "2026-12-22T10:00:00.000Z", id: "temp-123" }),
    ).toBeNull();
    expect(
      messageCursorOrFilter({
        createdAt: '2026-12-22"),or(1',
        id: "00000000-0000-4000-8000-000000000001",
      }),
    ).toBeNull();
  });
});

describe("mergeMessages", () => {
  it("unions older + latest pages, fetched row wins, identity kept", () => {
    const a = msg({ id: "00000000-0000-4000-8000-000000000001", created_at: "2026-12-22T10:00:00.000Z" });
    const b = msg({ id: "00000000-0000-4000-8000-000000000002", created_at: "2026-12-22T10:01:00.000Z", status: "sent" });
    const older = msg({ id: "00000000-0000-4000-8000-000000000000", created_at: "2026-12-22T09:59:00.000Z" });
    const bUpdated = { ...b, status: "read" as const };
    const merged = mergeMessages([a, b], [older, { ...a }, bUpdated]);
    expect(merged.map((m) => m.id)).toEqual([older.id, a.id, b.id]);
    expect(merged[1]).toBe(a);
    expect(merged[2].status).toBe("read");
  });

  it("drops stale optimistic temps but keeps in-flight ones", () => {
    const fetchStart = Date.parse("2026-12-22T10:05:00.000Z");
    const staleTemp = msg({ id: "temp-1", created_at: "2026-12-22T10:04:00.000Z" });
    const freshTemp = msg({ id: "temp-2", created_at: "2026-12-22T10:06:00.000Z" });
    const real = msg();
    const merged = mergeMessages([staleTemp, freshTemp], [real], {
      dropTempBefore: fetchStart,
    });
    expect(merged.map((m) => m.id)).toEqual([real.id, "temp-2"]);
  });
});
