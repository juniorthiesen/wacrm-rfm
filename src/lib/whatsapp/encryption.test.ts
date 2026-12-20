import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, isLegacyFormat } from "./encryption";

const KEY_HEX = process.env.ENCRYPTION_KEY!;

function cbcEncryptLegacy(plaintext: string): string {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(
    "aes-256-cbc",
    Buffer.from(KEY_HEX, "hex"),
    iv,
  );
  let ct = cipher.update(plaintext, "utf8", "hex");
  ct += cipher.final("hex");
  return `${iv.toString("hex")}:${ct}`;
}

describe("encryption", () => {
  describe("encrypt / decrypt round-trip", () => {
    it("recovers the original plaintext", () => {
      const ct = encrypt("EAAG... fake WhatsApp token");
      expect(decrypt(ct)).toBe("EAAG... fake WhatsApp token");
    });

    it("produces three colon-separated parts (GCM)", () => {
      const ct = encrypt("anything");
      expect(ct.split(":")).toHaveLength(3);
    });

    it("uses a fresh IV per encrypt so identical plaintexts produce different ciphertexts", () => {
      const a = encrypt("same input");
      const b = encrypt("same input");
      expect(a).not.toBe(b);
      expect(decrypt(a)).toBe("same input");
      expect(decrypt(b)).toBe("same input");
    });

    it("roundtrips empty string", () => {
      const ct = encrypt("");
      expect(decrypt(ct)).toBe("");
    });

    it("roundtrips multibyte UTF-8", () => {
      const ct = encrypt("token-✓-🔐-žąsis");
      expect(decrypt(ct)).toBe("token-✓-🔐-žąsis");
    });
  });

  describe("GCM authentication", () => {
    it("rejects ciphertext tampered after encryption", () => {
      const ct = encrypt("secret");
      const [ivHex, ctHex, tagHex] = ct.split(":");
      // Flip a byte in the ciphertext body — auth tag will mismatch.
      const tamperedCtHex =
        (parseInt(ctHex.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, "0") +
        ctHex.slice(2);
      expect(() =>
        decrypt(`${ivHex}:${tamperedCtHex}:${tagHex}`),
      ).toThrow();
    });

    it("rejects a swapped auth tag", () => {
      const ct = encrypt("secret");
      const [ivHex, ctHex] = ct.split(":");
      const bogusTag = "00".repeat(16);
      expect(() => decrypt(`${ivHex}:${ctHex}:${bogusTag}`)).toThrow();
    });

    it("rejects a GCM IV of the wrong length", () => {
      const ct = encrypt("secret");
      const [, ctHex, tagHex] = ct.split(":");
      const shortIv = "00".repeat(8); // 8 bytes ≠ 12
      expect(() => decrypt(`${shortIv}:${ctHex}:${tagHex}`)).toThrow(
        /GCM IV length/,
      );
    });

    it("rejects a GCM auth tag of the wrong length", () => {
      const ct = encrypt("secret");
      const [ivHex, ctHex] = ct.split(":");
      const shortTag = "00".repeat(8); // 8 bytes ≠ 16
      expect(() => decrypt(`${ivHex}:${ctHex}:${shortTag}`)).toThrow(
        /auth-tag length/,
      );
    });
  });

  describe("legacy CBC compatibility (read-only)", () => {
    it("decrypts a CBC blob produced by the previous codepath", () => {
      const legacy = cbcEncryptLegacy("old-token");
      expect(decrypt(legacy)).toBe("old-token");
    });

    it("rejects a CBC blob with the wrong IV length", () => {
      // 8-byte IV (16 hex chars) instead of 16 bytes.
      const bogus = "00".repeat(8) + ":" + "00".repeat(16);
      expect(() => decrypt(bogus)).toThrow(/CBC IV length/);
    });
  });

  describe("format detection", () => {
    it("isLegacyFormat returns true for two-part CBC strings", () => {
      const legacy = cbcEncryptLegacy("anything");
      expect(isLegacyFormat(legacy)).toBe(true);
    });

    it("isLegacyFormat returns false for three-part GCM strings", () => {
      const modern = encrypt("anything");
      expect(isLegacyFormat(modern)).toBe(false);
    });
  });

  describe("malformed input", () => {
    it("throws on a single-token blob (no colons)", () => {
      expect(() => decrypt("not-encrypted-at-all")).toThrow(
        /unrecognised format/,
      );
    });

    it("throws on a four-part blob", () => {
      expect(() => decrypt("aa:bb:cc:dd")).toThrow(/unrecognised format/);
    });
  });
});

describe("key rotation (ENCRYPTION_KEYS)", () => {
  const KEY2 = "11".repeat(32);
  const KEY3 = "22".repeat(32);

  function withKeys(keys: string | undefined, fn: () => void) {
    const previous = process.env.ENCRYPTION_KEYS;
    if (keys === undefined) delete process.env.ENCRYPTION_KEYS;
    else process.env.ENCRYPTION_KEYS = keys;
    try {
      fn();
    } finally {
      if (previous === undefined) delete process.env.ENCRYPTION_KEYS;
      else process.env.ENCRYPTION_KEYS = previous;
    }
  }

  it("reads key-1 values after key 2 is added, writes v2", () => {
    const legacyGcm = encrypt("token-v1");
    const legacyCbc = cbcEncryptLegacy("token-cbc");
    expect(legacyGcm.startsWith("v")).toBe(false);
    withKeys(`2:${KEY2}`, () => {
      expect(decrypt(legacyGcm)).toBe("token-v1");
      expect(decrypt(legacyCbc)).toBe("token-cbc");
      const rotated = encrypt(decrypt(legacyGcm));
      expect(rotated.startsWith("v2:")).toBe(true);
      expect(decrypt(rotated)).toBe("token-v1");
      expect(isLegacyFormat(legacyGcm)).toBe(true);
      expect(isLegacyFormat(rotated)).toBe(false);
    });
  });

  it("highest id wins; older listed keys still decrypt", () => {
    let v2 = "";
    withKeys(`2:${KEY2}`, () => {
      v2 = encrypt("under-2");
    });
    withKeys(`3:${KEY3},2:${KEY2}`, () => {
      expect(decrypt(v2)).toBe("under-2");
      expect(encrypt("x").startsWith("v3:")).toBe(true);
      expect(isLegacyFormat(v2)).toBe(true);
    });
  });

  it("wrong or missing key fails without producing plaintext", () => {
    let v2 = "";
    withKeys(`2:${KEY2}`, () => {
      v2 = encrypt("secret");
    });
    // Key 2 absent entirely.
    withKeys(undefined, () => {
      expect(() => decrypt(v2)).toThrow(/needs key 2/);
    });
    // Key 2 present but wrong value: GCM auth must reject.
    withKeys(`2:${KEY3}`, () => {
      expect(() => decrypt(v2)).toThrow(/failed authentication/);
    });
  });

  it("rejects malformed keyrings", () => {
    withKeys("2:not-hex", () => {
      expect(() => encrypt("x")).toThrow(/64 hex/);
    });
    withKeys(`2:${KEY2},2:${KEY3}`, () => {
      expect(() => encrypt("x")).toThrow(/more than once/);
    });
    // ENCRYPTION_KEY is all-zero in tests; a different key 1 conflicts.
    withKeys(`1:${KEY2}`, () => {
      expect(() => encrypt("x")).toThrow(/differs from key 1/);
    });
  });
});
