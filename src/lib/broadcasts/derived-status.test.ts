import { describe, expect, it } from "vitest";
import {
  deriveBroadcastStatus,
  estimateBroadcastCostBRL,
} from "./derived-status";

const base = {
  status: "sent",
  total_recipients: 100,
  sent_count: 100,
  delivered_count: 90,
  failed_count: 10,
};

describe("deriveBroadcastStatus (V9)", () => {
  it("does not call 0% delivery plain 'Enviado'", () => {
    const d = deriveBroadcastStatus({ ...base, delivered_count: 0, failed_count: 0 });
    expect(d.label).toContain("sem entrega confirmada");
    expect(d.warn).toBe(true);
  });

  it("reports total delivery failure and empty sends honestly", () => {
    expect(
      deriveBroadcastStatus({ ...base, delivered_count: 0, failed_count: 100 }).label,
    ).toBe("Falhou na entrega");
    expect(
      deriveBroadcastStatus({
        ...base,
        sent_count: 0,
        delivered_count: 0,
        failed_count: 0,
      }).label,
    ).toBe("Sem entregas registradas");
  });

  it("keeps Enviado with a failure note when some delivered", () => {
    const d = deriveBroadcastStatus(base);
    expect(d.label).toBe("Enviado");
    expect(d.note).toContain("10");
  });

  it("passes through non-sent statuses in PT", () => {
    expect(deriveBroadcastStatus({ ...base, status: "draft" }).label).toBe("Rascunho");
    expect(deriveBroadcastStatus({ ...base, status: "sending" }).label).toBe("Enviando");
  });
});

describe("estimateBroadcastCostBRL (F24)", () => {
  it("multiplies recipients by the per-message estimate", () => {
    expect(estimateBroadcastCostBRL(100, 0.25)).toBe(25);
    expect(estimateBroadcastCostBRL(0, 0.25)).toBe(0);
    expect(estimateBroadcastCostBRL(100, -1)).toBe(0);
  });
});
