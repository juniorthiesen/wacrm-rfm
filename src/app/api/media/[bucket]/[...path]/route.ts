import { supabaseAdmin } from '@/lib/automations/admin-client'
import { servePrivateMedia } from '@/lib/storage/media-access'
import { createClient } from '@/lib/supabase/server'

/**
 * GET /api/media/<bucket>/<user_id>/...
 *
 * Only read path for private Storage buckets (migration 056).
 * Session-authenticated and owner-only; see media-access.ts.
 * The privileged download happens only after the owner check, so
 * the service-role client never serves another user's object.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ bucket: string; path: string[] }> },
) {
  const { bucket, path } = await params
  return servePrivateMedia(bucket, path ?? [], {
    async getUserId() {
      const db = await createClient()
      const {
        data: { user },
      } = await db.auth.getUser()
      return user?.id ?? null
    },
    async download(bucketName, objectPath) {
      const { data, error } = await supabaseAdmin()
        .storage.from(bucketName)
        .download(objectPath)
      if (error || !data) return null
      return {
        body: data,
        contentType: data.type || null,
        size: data.size,
      }
    },
  })
}
