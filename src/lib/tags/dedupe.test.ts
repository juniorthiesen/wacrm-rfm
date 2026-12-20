import { describe, expect, it } from "vitest";
import { dedupeTagsByName, dedupedTagList } from "./dedupe";

describe("dedupeTagsByName", () => {
  it("keeps the first row per name and collects alias ids", () => {
    const rows = [
      { id: "a1", name: "Sutiã" },
      { id: "b1", name: "Kit" },
      { id: "a2", name: "Sutiã" },
      { id: "a3", name: "Sutiã" },
    ];
    expect(dedupeTagsByName(rows)).toEqual([
      { tag: { id: "a1", name: "Sutiã" }, aliasIds: ["a1", "a2", "a3"] },
      { tag: { id: "b1", name: "Kit" }, aliasIds: ["b1"] },
    ]);
    expect(dedupedTagList(rows).map((t) => t.id)).toEqual(["a1", "b1"]);
  });

  it("handles empty input", () => {
    expect(dedupeTagsByName([])).toEqual([]);
  });
});
