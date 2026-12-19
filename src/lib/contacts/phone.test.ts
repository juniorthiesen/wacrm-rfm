import { describe, expect, it } from "vitest";
import { formatPhone } from "./phone";

describe("formatPhone", () => {
  it("formata celular BR com DDI", () => {
    expect(formatPhone("5541999998888")).toBe("+55 (41) 99999-8888");
    expect(formatPhone("+55 41 99999-8888")).toBe("+55 (41) 99999-8888");
  });
  it("formata fixo BR com DDI", () => {
    expect(formatPhone("554133334444")).toBe("+55 (41) 3333-4444");
  });
  it("formata BR sem DDI", () => {
    expect(formatPhone("41999998888")).toBe("(41) 99999-8888");
    expect(formatPhone("(41) 3333-4444")).toBe("(41) 3333-4444");
  });
  it("agrupa internacional sem inventar máscara", () => {
    expect(formatPhone("+12025550123")).toBe("+120 255 501 23");
  });
  it("preserva valores curtos/vazios", () => {
    expect(formatPhone(null)).toBe("");
    expect(formatPhone(undefined)).toBe("");
    expect(formatPhone("1234")).toBe("1234");
  });
});
