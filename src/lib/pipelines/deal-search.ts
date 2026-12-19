import type { Deal } from "@/types";

/** Remove acentos e baixa a caixa para busca tolerante ("joao" acha "João"). */
export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Busca de negócios do funil (F19): casa título, nome/telefone/e-mail/
 * empresa do contato e responsável. Telefone casa por dígitos, então
 * "99999" encontra "+55 (41) 99999-8888" mesmo sem máscara no banco.
 */
export function dealMatchesSearch(deal: Deal, query: string): boolean {
  const q = normalizeSearchText(query);
  if (!q) return true;
  const haystacks = [
    deal.title,
    deal.contact?.name,
    deal.contact?.email,
    deal.contact?.company,
    deal.assignee?.full_name,
  ];
  if (haystacks.some((h) => h && normalizeSearchText(h).includes(q))) {
    return true;
  }
  const qDigits = q.replace(/\D/g, "");
  if (qDigits.length >= 3 && deal.contact?.phone) {
    return deal.contact.phone.replace(/\D/g, "").includes(qDigits);
  }
  return false;
}
