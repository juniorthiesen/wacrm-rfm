import crypto from "node:crypto";

/**
 * Shared cron auth (T1b): constant-time compare, accepts
 * `Authorization: Bearer <secret>` (Vercel Cron) or `x-cron-secret`
 * (external pinger), secret from CRON_SECRET falling back to
 * AUTOMATION_CRON_SECRET. Fail-closed when neither is set.
 * Returns "unconfigured" so routes can keep their 503 contract.
 */
export function cronAuth(request: Request): "ok" | "unauthorized" | "unconfigured" {
  const secret =
    process.env.CRON_SECRET?.trim() ||
    process.env.AUTOMATION_CRON_SECRET?.trim();
  if (!secret) return "unconfigured";
  const presented = [
    request.headers.get("x-cron-secret"),
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, ""),
  ];
  const expected = crypto.createHash("sha256").update(secret).digest();
  for (const value of presented) {
    if (!value) continue;
    const digest = crypto.createHash("sha256").update(value).digest();
    if (crypto.timingSafeEqual(digest, expected)) return "ok";
  }
  return "unauthorized";
}
