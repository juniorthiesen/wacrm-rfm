import { describe, expect, it } from "vitest";

import {
  formatCompact,
  formatCurrencyBRL,
  formatCurrencyBRLCompact,
  formatDaysAgo,
  formatMultiplier,
  formatNumber,
  formatPercent,
  formatPhoneBR,
} from "./format";

// Intl usa NBSP (U+00A0) após "R$" e antes de "mil"; normaliza p/ o
// teste não depender do espaço exato do ICU.
const norm = (s: string) => s.replace(/\u00A0/g, " ");

describe("formatNumber", () => {
  it("milhar pt-BR", () => {
    expect(formatNumber(36081)).toBe("36.081");
    expect(formatNumber(4229)).toBe("4.229");
    expect(formatNumber(0)).toBe("0");
    expect(formatNumber(-1458)).toBe("-1.458");
  });

  it("casas decimais com vírgula", () => {
    expect(formatNumber(3, { fractionDigits: 1 })).toBe("3,0");
    expect(formatNumber(0.7, { fractionDigits: 2 })).toBe("0,70");
  });

  it("respeita locale da tela e cai p/ pt-BR se inválido", () => {
    expect(formatNumber(36081, { locale: "en-US" })).toBe("36,081");
    expect(formatNumber(36081, { locale: "não-é-locale!" })).toBe("36.081");
  });

  it("não-finito vira travessão", () => {
    expect(formatNumber(Number.NaN)).toBe("—");
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatCompact", () => {
  it("compacto pt-BR, sem k/M en-US", () => {
    expect(norm(formatCompact(29600))).toBe("29,6 mil");
    expect(norm(formatCompact(4229))).toBe("4,2 mil");
    expect(norm(formatCompact(1_500_000))).toBe("1,5 mi");
    expect(formatCompact(999)).toBe("999");
  });

  it("respeita locale", () => {
    expect(formatCompact(29600, { locale: "en-US" })).toBe("29.6K");
  });
});

describe("formatPercent", () => {
  it("valor já em %: 34 -> 34,0%", () => {
    expect(formatPercent(34)).toBe("34,0%");
    expect(formatPercent(0)).toBe("0,0%");
  });

  it("casas configuráveis", () => {
    expect(formatPercent(34, { fractionDigits: 0 })).toBe("34%");
    expect(formatPercent(1.234, { fractionDigits: 2 })).toBe("1,23%");
  });

  it("respeita locale", () => {
    expect(formatPercent(34, { locale: "en-US" })).toBe("34.0%");
  });
});

describe("formatCurrencyBRL", () => {
  it("com centavos por padrão", () => {
    expect(norm(formatCurrencyBRL(0))).toBe("R$ 0,00");
    expect(norm(formatCurrencyBRL(1234.5))).toBe("R$ 1.234,50");
  });

  it("sem centavos consistente (nunca R$0)", () => {
    expect(norm(formatCurrencyBRL(0, { cents: false }))).toBe("R$ 0");
    expect(norm(formatCurrencyBRL(183, { cents: false }))).toBe("R$ 183");
    expect(norm(formatCurrencyBRL(4229, { cents: false }))).toBe("R$ 4.229");
  });
});

describe("formatCurrencyBRLCompact", () => {
  it("curto p/ cards: R$ 0 / R$ 183 / R$ 29,6 mil", () => {
    expect(norm(formatCurrencyBRLCompact(0))).toBe("R$ 0");
    expect(norm(formatCurrencyBRLCompact(183))).toBe("R$ 183");
    expect(norm(formatCurrencyBRLCompact(29600))).toBe("R$ 29,6 mil");
    expect(norm(formatCurrencyBRLCompact(1_500_000))).toBe("R$ 1,5 mi");
  });
});

describe("formatMultiplier", () => {
  it("ROAS com vírgula", () => {
    expect(formatMultiplier(0)).toBe("0,00x");
    expect(formatMultiplier(2.5)).toBe("2,50x");
    expect(formatMultiplier(2.5, { fractionDigits: 1 })).toBe("2,5x");
  });
});

describe("formatPhoneBR", () => {
  it("re-exporta o helper existente de contacts/phone", () => {
    expect(formatPhoneBR("5541999998888")).toBe("+55 (41) 99999-8888");
    expect(formatPhoneBR(null)).toBe("");
  });
});

describe("formatDaysAgo", () => {
  it("exato até 1 ano, anos com 1 casa depois", () => {
    expect(formatDaysAgo(0)).toBe("hoje");
    expect(formatDaysAgo(1)).toBe("há 1 dia");
    expect(formatDaysAgo(90)).toBe("há 90 dias");
    expect(formatDaysAgo(364)).toBe("há 364 dias");
    expect(formatDaysAgo(365)).toBe("há 1 ano");
    expect(formatDaysAgo(1116)).toBe("há 3,1 anos");
  });

  it("respeita locale e não quebra com inválido", () => {
    expect(formatDaysAgo(90, { locale: "en-US" })).toBe("90 days ago");
    expect(formatDaysAgo(Number.NaN)).toBe("—");
    expect(formatDaysAgo(-5)).toBe("hoje");
  });
});
