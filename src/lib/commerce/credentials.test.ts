import { describe, expect, it } from "vitest";
import {
  credentialPresence,
  decryptCredentials,
  decryptWebhookSecret,
  encryptCredentials,
  encryptWebhookSecret,
} from "./credentials";
import {
  decryptStoredSecret,
  encryptStoredSecret,
  isStoredSecretCurrent,
  reencryptStoredSecret,
} from "@/lib/whatsapp/encryption";
import { resolveWebhookOwner } from "@/lib/whatsapp/webhook-scope";

describe("stored secrets (Meta Ads / Woo, T1b)", () => {
  it("legacy plaintext reads as-is (deploy cannot break credentials)", () => {
    expect(decryptStoredSecret("EAAG-legacy-meta-token")).toBe(
      "EAAG-legacy-meta-token",
    );
    expect(decryptCredentials({ consumer_key: "ck_plain", consumer_secret: "cs_plain" })).toEqual({
      consumer_key: "ck_plain",
      consumer_secret: "cs_plain",
    });
    expect(decryptWebhookSecret("abc123")).toBe("abc123");
    expect(decryptWebhookSecret(null)).toBeNull();
  });

  it("writes are enc1-wrapped ciphertext and round-trip", () => {
    const stored = encryptStoredSecret("EAAG-secret");
    expect(stored.startsWith("enc1:")).toBe(true);
    expect(stored).not.toContain("EAAG-secret");
    expect(decryptStoredSecret(stored)).toBe("EAAG-secret");
    expect(isStoredSecretCurrent(stored)).toBe(true);
    expect(isStoredSecretCurrent("EAAG-plain")).toBe(false);
  });

  it("plaintext that looks like ciphertext is not mistaken for it", () => {
    const lookalike = `${"ab".repeat(12)}:${"cd".repeat(8)}:${"ef".repeat(16)}`;
    expect(decryptStoredSecret(lookalike)).toBe(lookalike);
  });

  it("reencrypt migrates plaintext and is idempotent in value", () => {
    const migrated = reencryptStoredSecret("cs_legacy");
    expect(migrated.startsWith("enc1:")).toBe(true);
    expect(decryptStoredSecret(migrated)).toBe("cs_legacy");
    const again = reencryptStoredSecret(migrated);
    expect(decryptStoredSecret(again)).toBe("cs_legacy");
  });

  it("credentials encrypt/decrypt + presence flags never expose values", () => {
    const stored = encryptCredentials({
      consumer_key: "ck_x",
      consumer_secret: "cs_y",
    });
    expect(stored.consumer_key.startsWith("enc1:")).toBe(true);
    expect(JSON.stringify(stored)).not.toContain("cs_y");
    expect(decryptCredentials(stored)).toEqual({
      consumer_key: "ck_x",
      consumer_secret: "cs_y",
    });
    expect(credentialPresence(stored)).toEqual({
      has_consumer_key: true,
      has_consumer_secret: true,
    });
    expect(credentialPresence(null)).toEqual({
      has_consumer_key: false,
      has_consumer_secret: false,
    });
    expect(decryptWebhookSecret(encryptWebhookSecret("whsec"))).toBe("whsec");
  });
});

describe("resolveWebhookOwner", () => {
  it("single config owns the delivery", () => {
    expect(resolveWebhookOwner([{ user_id: "u1" }])).toBe("u1");
  });
  it("zero or duplicate configs drop the delivery (no cross-tenant guess)", () => {
    expect(resolveWebhookOwner([])).toBeNull();
    expect(resolveWebhookOwner(null)).toBeNull();
    expect(resolveWebhookOwner([{ user_id: "u1" }, { user_id: "u2" }])).toBeNull();
  });
});
