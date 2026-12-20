/**
 * Owner resolution for WhatsApp webhook deliveries (T1b).
 * The HMAC proves the payload came from the Meta app, not which
 * tenant it belongs to: the owner is the single whatsapp_config row
 * for the payload's phone_number_id. Zero or duplicate rows mean the
 * delivery is dropped — never guessed, never applied cross-tenant.
 */
export function resolveWebhookOwner(
  configRows: ReadonlyArray<{ user_id: string }> | null | undefined,
): string | null {
  if (!configRows || configRows.length !== 1) return null
  return configRows[0].user_id
}
