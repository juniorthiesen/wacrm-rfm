import { describe, expect, it } from "vitest";
import {
  clearDraftText,
  draftKey,
  loadDraftText,
  saveDraftText,
  type DraftStorage,
} from "./drafts";

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe("inbox drafts (F14)", () => {
  it("keys drafts by conversation so text never leaks across threads", () => {
    const s = memoryStorage();
    saveDraftText("conv-a", "texto para A", s);
    saveDraftText("conv-b", "texto para B", s);
    expect(loadDraftText("conv-a", s)).toBe("texto para A");
    expect(loadDraftText("conv-b", s)).toBe("texto para B");
    expect(loadDraftText("conv-c", s)).toBe("");
    expect(draftKey("conv-a")).not.toBe(draftKey("conv-b"));
  });

  it("clears only the sent conversation's draft", () => {
    const s = memoryStorage();
    saveDraftText("conv-a", "oi", s);
    saveDraftText("conv-b", "olá", s);
    clearDraftText("conv-a", s);
    expect(loadDraftText("conv-a", s)).toBe("");
    expect(loadDraftText("conv-b", s)).toBe("olá");
  });

  it("saving empty text removes the entry and missing storage is safe", () => {
    const s = memoryStorage();
    saveDraftText("conv-a", "oi", s);
    saveDraftText("conv-a", "", s);
    expect(s.map.size).toBe(0);
    expect(loadDraftText("conv-a", null)).toBe("");
    expect(() => saveDraftText("conv-a", "oi", null)).not.toThrow();
  });
});
