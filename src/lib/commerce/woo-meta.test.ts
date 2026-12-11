import { describe, it, expect } from "vitest";
import {
  extractPixData,
  findMetaValue,
  formatDueDate,
  TRACKING_META_KEYS,
} from "./woo-meta";

describe("extractPixData", () => {
  it("reads PagHiper's wc_paghiper_data object", () => {
    const meta = [
      { key: "_paghiper_pix_payer_name", value: "Fulana" },
      {
        key: "wc_paghiper_data",
        value: {
          emv: "00020101021226PIXCODE",
          pix_url: "https://pix.paghiper.com/checkout/abc",
          current_transaction_due_date: "2026-12-12",
          order_transaction_due_date: "2026-12-11",
          status: "pending",
        },
      },
    ];
    expect(extractPixData(meta)).toEqual({
      code: "00020101021226PIXCODE",
      url: "https://pix.paghiper.com/checkout/abc",
      due_date: "12/12",
    });
  });

  it("prefers flat gateway keys for the code", () => {
    const meta = [
      { key: "wc_paghiper_data", value: { emv: "PAGHIPER", pix_url: "u" } },
      { key: "woo_pix_code", value: "FLAT" },
    ];
    expect(extractPixData(meta).code).toBe("FLAT");
  });

  it("falls back to the order due date", () => {
    const meta = [
      { key: "wc_paghiper_data", value: { order_transaction_due_date: "2026-01-05 23:59:59" } },
    ];
    expect(extractPixData(meta).due_date).toBe("05/01");
  });

  it("returns empty strings when nothing is there", () => {
    expect(extractPixData(undefined)).toEqual({ code: "", url: "", due_date: "" });
    expect(extractPixData([{ key: "wc_paghiper_data", value: "serialized" }])).toEqual({
      code: "",
      url: "",
      due_date: "",
    });
  });
});

describe("findMetaValue", () => {
  it("skips object values instead of rendering [object Object]", () => {
    const meta = [
      { key: "_tracking_code", value: { nested: true } },
      { key: "tracking_code", value: "BR123" },
    ];
    expect(findMetaValue(meta, TRACKING_META_KEYS)).toBe("BR123");
  });

  it("skips blanks and coerces numbers", () => {
    expect(findMetaValue([{ key: "a", value: "  " }, { key: "b", value: 42 }], ["a", "b"])).toBe("42");
  });
});

describe("formatDueDate", () => {
  it("formats ISO dates and rejects garbage", () => {
    expect(formatDueDate("2026-12-12")).toBe("12/12");
    expect(formatDueDate("12/12/2026")).toBe("");
  });
});
