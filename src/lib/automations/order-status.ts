/**
 * WooCommerce statuses that mean "order placed, payment not received yet".
 * Pix (PagHiper) and boleto orders sit in `on-hold` until paid or cancelled;
 * some gateways leave them in `pending`. The "wc-" prefix shows up in rows
 * synced from the REST API, so both spellings count.
 */
const AWAITING_PAYMENT_STATUSES = new Set(['pending', 'on-hold'])

export function isAwaitingPaymentStatus(status: unknown): boolean {
  if (typeof status !== 'string') return false
  const s = status.trim().toLowerCase().replace(/^wc-/, '')
  return AWAITING_PAYMENT_STATUSES.has(s)
}
