/**
 * Response headers for the inbound WhatsApp media proxy.
 *
 * The proxy serves customer-sent files from the app origin. Echoing
 * Meta's Content-Type inline would let a customer-sent HTML, SVG or
 * XML document run script on the app origin when opened from the
 * inbox. Only common image/audio/video types are served inline;
 * everything else is an attachment, and every response carries
 * nosniff plus a sandboxing CSP.
 *
 * The media is authenticated and per-user, so the cache directive is
 * `private` — a shared cache must never keep one user's media.
 */

const FALLBACK_CONTENT_TYPE = 'application/octet-stream'

const INLINE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/aac',
  'audio/amr',
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/opus',
  'video/mp4',
  'video/3gpp',
])

const EXTENSION_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'image/svg+xml': 'svg',
  'text/html': 'html',
}

const MIME_TYPE_PATTERN =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

const SAFE_MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export const MEDIA_PROXY_CSP = "default-src 'none'; sandbox"
export const MEDIA_PROXY_CACHE_CONTROL = 'private, max-age=86400'

export function baseMimeType(contentType?: string | null): string | null {
  if (!contentType) return null
  const base = contentType.split(';')[0].trim().toLowerCase()
  return MIME_TYPE_PATTERN.test(base) ? base : null
}

export function isInlineSafeMimeType(mimeType: string | null): boolean {
  return mimeType !== null && INLINE_TYPES.has(mimeType)
}

function attachmentDisposition(mediaId: string, mimeType: string): string {
  const extension = EXTENSION_BY_MIME[mimeType]
  if (!extension || !SAFE_MEDIA_ID_PATTERN.test(mediaId)) return 'attachment'
  return `attachment; filename="${mediaId}.${extension}"`
}

export function mediaProxyHeaders(
  mediaId: string,
  contentType?: string | null,
): Record<string, string> {
  const mimeType = baseMimeType(contentType) ?? FALLBACK_CONTENT_TYPE
  const inline = isInlineSafeMimeType(mimeType)
  return {
    'Content-Type': mimeType,
    'Content-Disposition': inline
      ? 'inline'
      : attachmentDisposition(mediaId, mimeType),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': MEDIA_PROXY_CSP,
    'Cache-Control': MEDIA_PROXY_CACHE_CONTROL,
  }
}
