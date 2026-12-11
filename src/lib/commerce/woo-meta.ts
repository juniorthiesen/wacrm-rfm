// Helpers that read WooCommerce `meta_data` entries: PIX payment data and
// tracking codes. Kept free of I/O so they can be unit-tested and shared
// by the webhook and any future sync path.

export interface WooMetaItem {
  key?: string;
  value?: unknown;
}

// Flat meta keys used by Brazilian PIX gateways to store the copy-paste
// payload. Probed in priority order; the first non-empty value wins.
//   - pix_copiar_colar              — generic / theme-installed
//   - _dados_cielo_api_pix_qrcode   — Cielo official plugin
//   - _pix_copy_and_paste           — Loja5 theme
//   - woo_pix_code                  — Pix for WooCommerce free plugin
//   - efi_pix_copy_and_paste        — Efí (formerly Gerencianet)
export const PIX_META_KEYS = [
  "pix_copiar_colar",
  "_dados_cielo_api_pix_qrcode",
  "_pix_copy_and_paste",
  "woo_pix_code",
  "efi_pix_copy_and_paste",
] as const;

// PagHiper (`paghiper_pix` gateway) stores everything in ONE object meta
// entry instead of flat keys:
//   wc_paghiper_data = {
//     emv: "<copia e cola>", pix_url: "<payment page>",
//     current_transaction_due_date: "YYYY-MM-DD", ...
//   }
export const PAGHIPER_META_KEY = "wc_paghiper_data";

// Tracking code keys vary by carrier plugin. Order matters — the more
// specific keys are checked first so a generic `_tracking_code` won't
// mask a Correios-specific value.
export const TRACKING_META_KEYS = [
  "_tracking_code",
  "tracking_code",
  "correios_tracking",
  "_tracking_number",
  "tracking_number",
] as const;

/**
 * Return the first non-empty value whose key matches one of
 * `candidateKeys`, coerced to string. Object/array values are skipped
 * (String() would render "[object Object]").
 */
export function findMetaValue(
  metaData: WooMetaItem[] | undefined | null,
  candidateKeys: readonly string[],
): string | null {
  if (!Array.isArray(metaData)) return null;
  const lookup = new Set(candidateKeys);
  for (const entry of metaData) {
    if (!entry?.key || !lookup.has(entry.key)) continue;
    const v = entry.value;
    if (v == null || typeof v === "object") continue;
    const s = String(v);
    if (s.trim().length > 0) return s;
  }
  return null;
}

function findMetaObject(
  metaData: WooMetaItem[] | undefined | null,
  key: string,
): Record<string, unknown> | null {
  if (!Array.isArray(metaData)) return null;
  for (const entry of metaData) {
    if (entry?.key !== key) continue;
    const v = entry.value;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return v as Record<string, unknown>;
    }
  }
  return null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** "2026-12-12" (or "2026-12-12 23:59:59") → "12/12". Anything else → "". */
export function formatDueDate(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  return m ? `${m[3]}/${m[2]}` : "";
}

export interface PixData {
  /** Copy-paste (EMV) payload. */
  code: string;
  /** Hosted payment page with QR code, when the gateway provides one. */
  url: string;
  /** Due date as dd/mm, when known. */
  due_date: string;
}

/**
 * Extract the PIX payment data from an order's meta. Flat gateway keys
 * are tried first, then PagHiper's `wc_paghiper_data` object. Missing
 * fields come back as "" so template interpolation never renders
 * "undefined".
 */
export function extractPixData(metaData: WooMetaItem[] | undefined | null): PixData {
  const flat = findMetaValue(metaData, PIX_META_KEYS) ?? "";
  const ph = findMetaObject(metaData, PAGHIPER_META_KEY);
  return {
    code: flat || str(ph?.emv),
    url: str(ph?.pix_url),
    due_date: formatDueDate(
      str(ph?.current_transaction_due_date) || str(ph?.order_transaction_due_date),
    ),
  };
}
