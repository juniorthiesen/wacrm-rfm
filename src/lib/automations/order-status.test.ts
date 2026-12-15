import { describe, expect, it } from "vitest";
import { isAwaitingPaymentStatus } from "./order-status";

describe("isAwaitingPaymentStatus", () => {
  it("is true for pending and on-hold, with or without the wc- prefix", () => {
    expect(isAwaitingPaymentStatus("on-hold")).toBe(true);
    expect(isAwaitingPaymentStatus("pending")).toBe(true);
    expect(isAwaitingPaymentStatus("wc-on-hold")).toBe(true);
    expect(isAwaitingPaymentStatus(" WC-Pending ")).toBe(true);
  });

  it("is false once the order is paid, cancelled or failed", () => {
    for (const s of ["processing", "completed", "separacao", "enviado", "cancelled", "failed", "refunded", "wc-processing"]) {
      expect(isAwaitingPaymentStatus(s)).toBe(false);
    }
  });

  it("is false for missing values", () => {
    expect(isAwaitingPaymentStatus(undefined)).toBe(false);
    expect(isAwaitingPaymentStatus(null)).toBe(false);
    expect(isAwaitingPaymentStatus("")).toBe(false);
  });
});
