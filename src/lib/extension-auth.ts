import crypto from "node:crypto";

/**
 * Browser-extension API auth (T1b). Previously fell back to the
 * Supabase service-role key and ran global cross-tenant queries.
 * Now: dedicated EXTENSION_API_KEY, bound to EXTENSION_USER_ID,
 * header-only, constant-time, fail-closed when either env is unset.
 * Every extension query must scope by the returned userId.
 */
export function extensionOwner(request: Request): string | null {
  const expected = process.env.EXTENSION_API_KEY?.trim();
  const userId = process.env.EXTENSION_USER_ID?.trim();
  if (!expected || !userId) return null;
  const presented = request.headers.get("x-api-key");
  if (!presented) return null;
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b) ? userId : null;
}
