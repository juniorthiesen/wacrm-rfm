/**
 * References to objects in private Supabase Storage buckets.
 *
 * Adapted from upstream f234984 to this fork's per-user tenancy:
 * every object lives under `<user_id>/...` (the convention the
 * `avatars` bucket already used, migration 008) and only that user
 * may read it, through `/api/media/<bucket>/<user_id>/...`.
 *
 * Only `avatars` is created by this fork's migrations today;
 * `flow-media` / `chat-media` are listed so a bucket created by hand
 * (or by a future feature) is private-by-default and served through
 * the same authorized route instead of a public URL.
 */

export const PRIVATE_MEDIA_BUCKETS = [
  'avatars',
  'flow-media',
  'chat-media',
] as const

export type MediaBucket = (typeof PRIVATE_MEDIA_BUCKETS)[number]

export const MEDIA_ROUTE_PREFIX = '/api/media/'

export interface MediaObjectRef {
  bucket: MediaBucket
  /** Full object path inside the bucket, `<user_id>/...`. */
  path: string
  /** Owning user id (first path segment), lowercased. */
  ownerId: string
}

const UUID_PATTERN =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const UUID = new RegExp(`^${UUID_PATTERN}$`)
const LEGACY_PUBLIC_URL = new RegExp(
  `^https?://[^/?#]+/storage/v1/object/public/([a-z-]+)/(${UUID_PATTERN}/[^?#]+)(?:[?#].*)?$`,
)
const UNSAFE_SEGMENT_CHARS = /[\\/\u0000-\u001f\u007f]/

export function isMediaBucket(value: string): value is MediaBucket {
  return (PRIVATE_MEDIA_BUCKETS as readonly string[]).includes(value)
}

/**
 * Validate a bucket + path segments pair. Returns null for anything
 * that is not a well-formed per-user object reference: unknown
 * bucket, missing owner folder, non-UUID owner, traversal or control
 * characters. Callers must treat null as 404, never as a fallback.
 */
export function parseMediaObject(
  bucket: string,
  segments: readonly string[],
): MediaObjectRef | null {
  if (!isMediaBucket(bucket) || segments.length < 2) return null
  const decoded: string[] = []
  for (const raw of segments) {
    let segment: string
    try {
      segment = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      UNSAFE_SEGMENT_CHARS.test(segment)
    ) {
      return null
    }
    decoded.push(segment)
  }
  if (!UUID.test(decoded[0])) return null
  return {
    bucket,
    path: decoded.join('/'),
    ownerId: decoded[0].toLowerCase(),
  }
}

/** Authorized-route URL for a stored object. */
export function mediaProxyUrl(bucket: MediaBucket, path: string): string {
  return `${MEDIA_ROUTE_PREFIX}${bucket}/${path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`
}

/**
 * Parse either an authorized-route URL or a legacy public Storage
 * URL into an object reference. Legacy URLs are recognised so old
 * rows can be normalised (migration 056 rewrites the known columns;
 * this is the runtime equivalent for anything it misses).
 */
export function parseMediaUrl(
  url: string | null | undefined,
): MediaObjectRef | null {
  if (!url) return null
  const value = url.trim()
  if (value.startsWith(MEDIA_ROUTE_PREFIX)) {
    const [bucket, ...segments] = value
      .slice(MEDIA_ROUTE_PREFIX.length)
      .split(/[?#]/)[0]
      .split('/')
    return parseMediaObject(bucket, segments)
  }
  const legacy = LEGACY_PUBLIC_URL.exec(value)
  if (!legacy) return null
  return parseMediaObject(legacy[1], legacy[2].split('/'))
}

/** Rewrite a legacy public Storage URL to the authorized route. */
export function normalizeMediaUrl(
  url: string | null | undefined,
): string | null {
  if (!url) return null
  const ref = parseMediaUrl(url)
  return ref ? mediaProxyUrl(ref.bucket, ref.path) : url
}
