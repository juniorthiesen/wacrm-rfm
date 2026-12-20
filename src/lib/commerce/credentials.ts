import {
  decryptStoredSecret,
  encryptStoredSecret,
} from "@/lib/whatsapp/encryption";

/**
 * WooCommerce credentials at rest (T1b). `integration_configs.credentials`
 * JSONB values and the `webhook_secret` column historically held
 * plaintext; they are now written `enc1:`-wrapped ciphertext via the
 * versioned keyring. Reads accept legacy plaintext, so existing rows
 * keep working until the reencrypt script migrates them.
 * Server-only: never import from a client component.
 */

export interface WooCredentials {
  consumer_key?: string;
  consumer_secret?: string;
}

const SECRET_KEYS = [
  "consumer_key",
  "consumer_secret",
  "access_token",
  "api_key",
  "api_secret",
  "secret",
  "token",
] as const;

/** Decrypt the secret fields of a stored credentials object. */
export function decryptCredentials(raw: unknown): WooCredentials {
  if (typeof raw !== "object" || raw === null) return {};
  const out: Record<string, string> = {};
  for (const key of SECRET_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "string" && value !== "") {
      out[key] = decryptStoredSecret(value);
    }
  }
  return out as WooCredentials;
}

/** Encrypt every secret field before writing the JSONB column. */
export function encryptCredentials(
  creds: WooCredentials,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SECRET_KEYS) {
    const value = (creds as Record<string, string | undefined>)[key];
    if (typeof value === "string" && value !== "") {
      out[key] = encryptStoredSecret(value);
    }
  }
  return out;
}

export function decryptWebhookSecret(stored: string | null): string | null {
  return stored ? decryptStoredSecret(stored) : null;
}

export function encryptWebhookSecret(plaintext: string): string {
  return encryptStoredSecret(plaintext);
}

/** Presence flags for API responses — never the secret itself. */
export function credentialPresence(raw: unknown): {
  has_consumer_key: boolean;
  has_consumer_secret: boolean;
} {
  const creds =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : {};
  return {
    has_consumer_key:
      typeof creds.consumer_key === "string" && creds.consumer_key !== "",
    has_consumer_secret:
      typeof creds.consumer_secret === "string" &&
      creds.consumer_secret !== "",
  };
}
