/**
 * Formata um telefone para leitura humana (V5 da crítica Impeccable).
 *
 * - Brasil com DDI:  5541999998888  -> "+55 (41) 99999-8888"
 * - Brasil sem DDI:  41999998888    -> "(41) 99999-8888"
 * - Fixo BR:         4133334444     -> "(41) 3333-4444"
 * - Internacional:   mantém o "+" e agrupa os dígitos em blocos,
 *                    sem inventar máscara de país desconhecido.
 * - Curto/estranho:  devolve o valor original aparado (não esconde dado).
 */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const raw = phone.trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8) return raw;

  const br = (ddd: string, rest: string) => {
    const cut = rest.length - 4;
    return `(${ddd}) ${rest.slice(0, cut)}-${rest.slice(cut)}`;
  };

  // BR com DDI 55: 55 + DDD (2) + 8/9 dígitos.
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    return `+55 ${br(digits.slice(2, 4), digits.slice(4))}`;
  }
  // BR sem DDI: DDD (2) + 8/9 dígitos, sem "+" explícito de outro país.
  if (!raw.startsWith("+") && (digits.length === 10 || digits.length === 11)) {
    return br(digits.slice(0, 2), digits.slice(2));
  }
  // Internacional genérico: blocos de 3 dígitos a partir da esquerda,
  // último bloco com o restante (2–4 dígitos) para não quebrar feio.
  const groups: string[] = [];
  let rest = digits;
  while (rest.length > 4) {
    groups.push(rest.slice(0, 3));
    rest = rest.slice(3);
  }
  groups.push(rest);
  return `+${groups.join(" ")}`;
}
