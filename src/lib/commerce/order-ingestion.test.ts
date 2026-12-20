import { describe, expect, it, vi } from "vitest";
import { ensureTag } from "./order-ingestion";

/** Minimal chainable Supabase stub for the tags table. */
function stubDb(opts: {
  existingIds: string[][];
  insertResult: { data: { id: string } | null; error: { code: string } | null };
}) {
  let selectCall = 0;
  const insert = vi.fn(() => ({
    select: () => ({ single: async () => opts.insertResult }),
  }));
  const from = vi.fn(() => ({
    select: () => {
      const ids = opts.existingIds[Math.min(selectCall++, opts.existingIds.length - 1)];
      const chain: Record<string, unknown> = {};
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = async () => ({ data: ids.map((id) => ({ id })) });
      return chain;
    },
    insert,
  }));
  return { db: { from } as never, insert };
}

describe("ensureTag", () => {
  it("returns the oldest copy when duplicates exist, without inserting", async () => {
    const { db, insert } = stubDb({
      existingIds: [["oldest", "copy2", "copy3"]],
      insertResult: { data: { id: "new" }, error: null },
    });
    await expect(ensureTag(db, "u1", "🛍️ Sutiã", "#000")).resolves.toBe("oldest");
    expect(insert).not.toHaveBeenCalled();
  });

  it("creates the tag when none exists", async () => {
    const { db } = stubDb({
      existingIds: [[]],
      insertResult: { data: { id: "created" }, error: null },
    });
    await expect(ensureTag(db, "u1", "Nova", "#000")).resolves.toBe("created");
  });

  it("re-reads the canonical row on unique violation (post-058 race)", async () => {
    const { db } = stubDb({
      existingIds: [[], ["winner"]],
      insertResult: { data: null, error: { code: "23505" } },
    });
    await expect(ensureTag(db, "u1", "Nova", "#000")).resolves.toBe("winner");
  });

  it("returns null on other insert errors", async () => {
    const { db } = stubDb({
      existingIds: [[]],
      insertResult: { data: null, error: { code: "42501" } },
    });
    await expect(ensureTag(db, "u1", "Nova", "#000")).resolves.toBeNull();
  });
});
