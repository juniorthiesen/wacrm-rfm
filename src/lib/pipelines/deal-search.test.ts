import { describe, expect, it } from "vitest";
import type { Deal } from "@/types";
import { dealMatchesSearch, normalizeSearchText } from "./deal-search";

const deal = {
  title: "Orçamento João Silva",
  contact: {
    name: "João Silva",
    phone: "5541999998888",
    email: "joao@exemplo.com",
    company: "Padaria Pão Dourado",
  },
  assignee: { full_name: "Maria Atendente" },
} as unknown as Deal;

describe("dealMatchesSearch", () => {
  it("busca vazia casa tudo", () => {
    expect(dealMatchesSearch(deal, "  ")).toBe(true);
  });
  it("casa título/contato sem acento", () => {
    expect(dealMatchesSearch(deal, "joao")).toBe(true);
    expect(dealMatchesSearch(deal, "orcamento")).toBe(true);
    expect(dealMatchesSearch(deal, "pao dourado")).toBe(true);
    expect(dealMatchesSearch(deal, "maria")).toBe(true);
  });
  it("casa telefone por dígitos", () => {
    expect(dealMatchesSearch(deal, "99999")).toBe(true);
    expect(dealMatchesSearch(deal, "(41) 99999")).toBe(true);
  });
  it("não casa termo ausente", () => {
    expect(dealMatchesSearch(deal, "xyz")).toBe(false);
  });
  it("normalizeSearchText remove acentos", () => {
    expect(normalizeSearchText("  AÇÃO ")).toBe("acao");
  });
});
