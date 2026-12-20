import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'
import { parseMediaObject, type MediaBucket } from './media-ref'

/**
 * Authorized serving of private Storage objects (T1 bloco 2).
 *
 * The route is the only read path once buckets are private: the
 * caller must be authenticated AND the object's owner folder must be
 * their own user id. Anything else is a 404 — never 403 — so the
 * route does not confirm that another user's object exists.
 *
 * Bytes are served through the app (not a signed-URL redirect) so
 * the anti-XSS headers from T1a-1 apply to the final response.
 */

export interface DownloadedObject {
  body: ReadableStream<Uint8Array> | ArrayBuffer | Blob
  contentType: string | null
  size: number | null
}

export interface MediaAccessDeps {
  /** Authenticated user id from the session, or null. */
  getUserId(): Promise<string | null>
  /** Download via a privileged client; null when missing. */
  download(
    bucket: MediaBucket,
    path: string,
  ): Promise<DownloadedObject | null>
}

function notFound(): Response {
  return Response.json(
    { error: 'Not found' },
    { status: 404, headers: { 'Cache-Control': 'private, no-store' } },
  )
}

function fileStem(path: string): string {
  const name = path.split('/').pop() ?? 'media'
  return name.replace(/\.[a-z0-9]+$/i, '') || 'media'
}

export async function servePrivateMedia(
  bucket: string,
  segments: readonly string[],
  deps: MediaAccessDeps,
): Promise<Response> {
  const ref = parseMediaObject(bucket, segments)
  if (!ref) return notFound()

  const userId = await deps.getUserId()
  if (!userId || userId.toLowerCase() !== ref.ownerId) return notFound()

  const object = await deps.download(ref.bucket, ref.path)
  if (!object) return notFound()

  const headers = mediaProxyHeaders(fileStem(ref.path), object.contentType)
  if (object.size !== null) headers['Content-Length'] = String(object.size)
  headers['Referrer-Policy'] = 'no-referrer'

  const body =
    object.body instanceof Blob ? object.body.stream() : object.body
  return new Response(body as BodyInit, { status: 200, headers })
}
