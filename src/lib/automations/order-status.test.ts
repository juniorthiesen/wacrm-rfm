import { describe, it, expect } from "vitest";
import { parseStatusList } from "./engine";

describe("parseStatusList", () => {
  it("splits, trims and lowercases", () => {
    expect(parseStatusList(" pending, On-Hold ,,")).toEqual(["pending", "on-hold"]);
  });
  it("handles empty operand", () => {
    expect(parseStatusList(undefined)).toEqual([]);
    expect(parseStatusList("")).toEqual([]);
  });
});
