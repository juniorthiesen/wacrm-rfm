import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getMediaUrl, openMediaStream } from '@/lib/whatsapp/meta-api'
import { isMetaMediaId } from '@/lib/whatsapp/meta-media-url'
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ mediaId: string }> }
) {
  try {
    const { mediaId } = await params

    if (!mediaId || !isMetaMediaId(mediaId)) {
      return NextResponse.json(
        { error: 'Invalid media ID' },
        { status: 400 }
      )
    }

    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    // Each call fans out to Meta (lookup + download). Budget it per
    // user so a script can't use the proxy as a Meta bandwidth pump.
    const limit = checkRateLimit(`whatsapp-media:${user.id}`, RATE_LIMITS.whatsappMedia)
    if (!limit.success) return rateLimitResponse(limit)

    // Fetch and decrypt WhatsApp config
    const { data: config, error: configError } = await supabase
      .from('whatsapp_config')
      .select('*')
      .eq('user_id', user.id)
      .single()

    if (configError || !config) {
      return NextResponse.json(
        { error: 'WhatsApp not configured' },
        { status: 400 }
      )
    }

    const accessToken = decrypt(config.access_token)

    // Get the download URL from Meta
    const mediaInfo = await getMediaUrl({ mediaId, accessToken })

    // Stream the binary through a byte-capped pipe instead of
    // buffering up to 100 MB per request. Headers neutralize active
    // content (HTML/SVG/XML from a customer) on the app origin and
    // keep the authenticated response out of shared caches.
    const { stream, contentType, contentLength } = await openMediaStream({
      downloadUrl: mediaInfo.url,
      accessToken,
    })

    const headers: Record<string, string> = {
      ...mediaProxyHeaders(mediaId, contentType || mediaInfo.mimeType),
    }
    if (contentLength !== null) headers['Content-Length'] = String(contentLength)

    return new Response(stream, { status: 200, headers })
  } catch (error) {
    console.error('Error in WhatsApp media GET:', error)
    return NextResponse.json(
      { error: 'Failed to fetch media' },
      { status: 500 }
    )
  }
}
