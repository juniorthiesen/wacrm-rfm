/**
 * In-memory per-key rate limiter.
 *
 * Fixed-window counter (not token bucket): every identifier gets a
 * fresh N-request budget each window. Simple, allocation-light, and
 * fine for a single-instance VPS — which is how forkers of this
 * template will usually deploy.
 *
 * Trade-off: a single Node process holds the Map, so horizontal scale
 * (multiple regions, multiple Hostinger nodes, Vercel serverless fan-
 * out) silently defeats the limit. If you scale beyond one instance,
 * swap the `check` implementation for Redis / Upstash / Cloudflare
 * Durable Objects keeping the same return shape. The call sites won't
 * change.
 *
 * Memory: entries are ~50 bytes each. With LIGHT_SWEEP below, expired
 * keys get cleared opportunistically on every ~1 000th call, so a
 * healthy instance stays in the low-MB range even with thousands of
 * distinct users. No background timer — works in serverless edge
 * runtimes that don't keep timers alive across requests.
 */

import { NextResponse } from 'next/server';

export interface RateLimitOptions {
  /** Max requests allowed in `windowMs`. */
  limit: number;
  /** Window size, milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  success: boolean;
  /** Requests still allowed in the current window. */
  remaining: number;
  /** Unix ms when the bucket refills. */
  reset: number;
  limit: number;
}

interface Entry {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Entry>();

// Opportunistic cleanup. Running a sweep on every call would be
// quadratic; running it 1-in-N lets the Map self-drain without a
// background timer.
const LIGHT_SWEEP_EVERY = 1000;
let callsSinceSweep = 0;

function sweepExpired(now: number) {
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
}

export function checkRateLimit(
  key: string,
  { limit, windowMs }: RateLimitOptions,
): RateLimitResult {
  const now = Date.now();

  callsSinceSweep += 1;
  if (callsSinceSweep >= LIGHT_SWEEP_EVERY) {
    callsSinceSweep = 0;
    sweepExpired(now);
  }

  const entry = buckets.get(key);

  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { success: true, remaining: limit - 1, reset: now + windowMs, limit };
  }

  if (entry.count >= limit) {
    return { success: false, remaining: 0, reset: entry.resetAt, limit };
  }

  entry.count += 1;
  return {
    success: true,
    remaining: limit - entry.count,
    reset: entry.resetAt,
    limit,
  };
}

/**
 * Standard 429 response with the headers clients expect (RFC 6585 +
 * draft-ietf-httpapi-ratelimit-headers). Callers just `return` this.
 */
export function rateLimitResponse(result: RateLimitResult): NextResponse {
  const retryAfterSec = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
  return NextResponse.json(
    {
      error: 'Rate limit exceeded',
      retry_after_seconds: retryAfterSec,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(retryAfterSec),
        'X-RateLimit-Limit': String(result.limit),
        'X-RateLimit-Remaining': String(result.remaining),
        'X-RateLimit-Reset': String(Math.ceil(result.reset / 1000)),
      },
    },
  );
}

const UNKNOWN_CLIENT_IP = 'unknown';
const HEADER_NAME_PATTERN = /^[a-z0-9-]+$/;

function rightmostHop(forwardedFor: string): string | null {
  const hops = forwardedFor
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  // The rightmost hop is the one appended by the nearest proxy;
  // everything left of it is client-supplied and spoofable.
  return hops[hops.length - 1] ?? null;
}

function readClientIpHeader(request: Request, header: string): string | null {
  const value = request.headers.get(header);
  if (!value) return null;
  if (header === 'x-forwarded-for') return rightmostHop(value);
  return value.trim() || null;
}

/**
 * Client IP for per-IP rate-limit keys on unauthenticated routes.
 *
 * When TRUSTED_CLIENT_IP_HEADER is set, ONLY that header is read —
 * set it to the header your platform/proxy guarantees (e.g.
 * `x-vercel-forwarded-for`, `cf-connecting-ip`) so clients can't
 * spoof their bucket by sending their own x-forwarded-for. When it
 * is unset, falls back to x-real-ip, then the rightmost
 * x-forwarded-for hop.
 */
export function getClientIp(request: Request): string {
  const trustedHeader = process.env.TRUSTED_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (trustedHeader) {
    if (!HEADER_NAME_PATTERN.test(trustedHeader)) return UNKNOWN_CLIENT_IP;
    return readClientIpHeader(request, trustedHeader) ?? UNKNOWN_CLIENT_IP;
  }
  return (
    readClientIpHeader(request, 'x-real-ip') ??
    readClientIpHeader(request, 'x-forwarded-for') ??
    UNKNOWN_CLIENT_IP
  );
}

/** Preconfigured budgets, tweak here not at call sites. */
export const RATE_LIMITS = {
  /** Individual message send. 60/min per user = one per second
   *  sustained, comfortable for a live human typing. */
  send: { limit: 60, windowMs: 60_000 },
  /** Broadcast dispatch. 5/min per user — even a 1 000-recipient
   *  broadcast is one call; this caps the rate at which a single user
   *  can launch campaigns, not the messages inside one. */
  broadcast: { limit: 5, windowMs: 60_000 },
  /** Reaction add/swap/remove. More permissive than send — users
   *  fidget with reactions and a single "swap" is actually two calls
   *  (remove + add) under the hood. */
  react: { limit: 120, windowMs: 60_000 },
  /** Inbound integration webhook (WooCommerce). Generous enough that a
   *  Black Friday burst from a single store doesn't hit the ceiling
   *  (~2/s sustained), but capped so a misbehaving WC instance can't
   *  flood our Meta send budget. WC retries with backoff on 429, so a
   *  brief throttle never loses events. */
  webhook: { limit: 120, windowMs: 60_000 },
  /** WhatsApp admin actions that call Meta (config save/verify,
   *  template submit/sync, Meta Ads sync). 30/min per user is far
   *  above human clicking and caps scripted fan-out to Meta. */
  whatsappAdmin: { limit: 30, windowMs: 60_000 },
  /** Inbound media proxy. One inbox screen can legitimately load
   *  dozens of thumbnails/voice notes; 240/min per user keeps that
   *  fluid while bounding Meta download fan-out. */
  whatsappMedia: { limit: 240, windowMs: 60_000 },
  /** Manual automation trigger — can send outbound WhatsApp, so it
   *  gets the same ceiling as other Meta-calling admin routes. */
  automationTrigger: { limit: 30, windowMs: 60_000 },
  /** Unauthenticated public lookups, keyed by client IP. */
  publicLookup: { limit: 30, windowMs: 60_000 },
} as const;

/** Test-only helper. Clears the in-memory state so unit tests don't
 *  leak buckets across files. Not wired up in production code. */
export function __resetRateLimitForTests() {
  buckets.clear();
  callsSinceSweep = 0;
}
