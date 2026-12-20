/**
 * Formatação de exibição unificada (pt-BR por padrão).
 *
 * Regras da tranche de eficiência (achados visuais 2026-12-20):
 * - Nada de `toFixed()` / `toLocaleString()` sem locale em tela: eles
 *   vazam o formato en-US ("34.0%", "29.6k", "36081") num app pt-BR.
 * - Telas i18n passam o `locale` que já têm; o default é "pt-BR".
 * - Valores monetários são BRL mesmo com UI em outro idioma (como já
 *   faziam dashboard/pipeline-donut): só o separador muda com o locale.
 * - Não-finito (NaN/Infinity) vira "—" em vez de vazar "NaN" na tela.
 */

export interface FormatOptions {
  /** BCP-47; default "pt-BR". Locale inválido cai para "pt-BR". */
  locale?: string;
  /** Casas decimais fixas (min = max). */
  fractionDigits?: number;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}

const DEFAULT_LOCALE = "pt-BR";

function numberFormat(
  options: FormatOptions,
  intl: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(options.locale ?? DEFAULT_LOCALE, intl);
  } catch {
    return new Intl.NumberFormat(DEFAULT_LOCALE, intl);
  }
}

function fraction(
  options: FormatOptions,
  defaultDigits?: number,
): Pick<
  Intl.NumberFormatOptions,
  "minimumFractionDigits" | "maximumFractionDigits"
> {
  return {
    minimumFractionDigits:
      options.minimumFractionDigits ?? options.fractionDigits ?? defaultDigits,
    maximumFractionDigits:
      options.maximumFractionDigits ?? options.fractionDigits ?? defaultDigits,
  };
}

/** Milhar pt-BR: 36081 -> "36.081"; com fractionDigits, "3,0". */
export function formatNumber(
  value: number,
  options: FormatOptions = {},
): string {
  if (!Number.isFinite(value)) return "—";
  return numberFormat(options, fraction(options)).format(value);
}

/** Compacto pt-BR: 29600 -> "29,6 mil"; 1_500_000 -> "1,5 mi". */
export function formatCompact(
  value: number,
  options: FormatOptions = {},
): string {
  if (!Number.isFinite(value)) return "—";
  return numberFormat(options, {
    notation: "compact",
    minimumFractionDigits: options.minimumFractionDigits ?? 0,
    maximumFractionDigits:
      options.maximumFractionDigits ?? options.fractionDigits ?? 1,
  }).format(value);
}

/**
 * Percentual com o valor JÁ em %: 34 -> "34,0%" (default 1 casa).
 * Para fração 0–1, multiplique por 100 antes (ou passe v * 100).
 */
export function formatPercent(
  value: number,
  options: FormatOptions = {},
): string {
  if (!Number.isFinite(value)) return "—";
  return numberFormat(options, {
    style: "percent",
    ...fraction(options, 1),
  }).format(value / 100);
}

/**
 * Moeda BRL: 0 -> "R$ 0,00". Com `{ cents: false }`, sem centavos de
 * forma consistente: 183 -> "R$ 183", 0 -> "R$ 0" (nunca "R$0").
 */
export function formatCurrencyBRL(
  value: number,
  options: FormatOptions & { cents?: boolean } = {},
): string {
  if (!Number.isFinite(value)) return "—";
  const digits = options.cents === false ? 0 : 2;
  return numberFormat(options, {
    style: "currency",
    currency: "BRL",
    ...fraction(options, digits),
  }).format(value);
}

/**
 * BRL curto p/ cards/donuts: abaixo de mil, "R$ 183" / "R$ 0";
 * acima, "R$ 29,6 mil" / "R$ 1,5 mi" (compacto no locale da tela,
 * símbolo sempre R$ porque o valor é BRL).
 */
export function formatCurrencyBRLCompact(
  value: number,
  options: FormatOptions = {},
): string {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) < 1_000) {
    return formatCurrencyBRL(value, { ...options, cents: false });
  }
  // NBSP p/ casar com o espaço que o Intl põe após "R$".
  return `R$\u00A0${formatCompact(value, options)}`;
}

/** Multiplicador/ROAS: 0 -> "0,00x" (default 2 casas; { fractionDigits: 1 } -> "0,0x"). */
export function formatMultiplier(
  value: number,
  options: FormatOptions = {},
): string {
  if (!Number.isFinite(value)) return "—";
  return `${formatNumber(value, { ...options, ...fraction(options, 2) })}x`;
}

/**
 * Telefone BR legível. O helper já existia em `@/lib/contacts/phone`
 * (com testes e imports espalhados); aqui só re-exporta com o nome
 * central, sem mover nem quebrar quem já importa de lá.
 */
export { formatPhone as formatPhoneBR } from "./contacts/phone";

/**
 * Recência legível a partir de dias (escolha: exato até 1 ano,
 * anos com 1 casa depois — "1116d" não diz nada, "há 3,1 anos" diz):
 * 0 -> "hoje", 1 -> "há 1 dia", 90 -> "há 90 dias",
 * 365 -> "há 1 ano", 1116 -> "há 3,1 anos".
 */
export function formatDaysAgo(
  days: number,
  options: Pick<FormatOptions, "locale"> = {},
): string {
  if (!Number.isFinite(days)) return "—";
  const locale = options.locale ?? DEFAULT_LOCALE;
  const whole = Math.max(0, Math.round(days));
  try {
    if (whole === 0) {
      return new Intl.RelativeTimeFormat(locale, {
        numeric: "auto",
      }).format(0, "day");
    }
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
    if (whole < 365) return rtf.format(-whole, "day");
    const years = Math.round((whole / 365.25) * 10) / 10;
    return rtf.format(-years, "year");
  } catch {
    return formatDaysAgo(days);
  }
}
