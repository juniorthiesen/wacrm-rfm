/**
 * Meta WhatsApp Cloud API helpers.
 *
 * Every function takes a single options object (named parameters) instead
 * of positional arguments. This was a deliberate choice after the same
 * swapped-args bug was found four times in a row with the positional form
 * (e.g. `(accessToken, phoneNumberId)` vs `(phoneNumberId, accessToken)`).
 * With named params, a typo surfaces immediately as a TypeScript error
 * instead of a runtime rejection from Meta.
 */

import { isMetaMediaId, parseMetaMediaUrl } from './meta-media-url'

const META_API_VERSION = 'v21.0'
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`

export interface MetaSendResult {
  messageId: string
}

export interface MetaPhoneInfo {
  id: string
  display_phone_number: string
  verified_name?: string
  quality_rating?: string
}

interface MetaErrorResponse {
  error?: { message?: string; code?: number; type?: string }
}

async function throwMetaError(response: Response, fallback: string): Promise<never> {
  let message = fallback
  try {
    const data = (await response.json()) as MetaErrorResponse
    if (data.error?.message) message = data.error.message
  } catch {
    // response body wasn't JSON — keep the fallback
  }
  throw new Error(message)
}

// ============================================================
// Phone number / account
// ============================================================

export interface VerifyPhoneNumberArgs {
  phoneNumberId: string
  accessToken: string
}

/**
 * Verify a Meta phone number ID by fetching its public metadata
 * (display_phone_number, verified_name, quality_rating).
 */
export async function verifyPhoneNumber(
  args: VerifyPhoneNumberArgs
): Promise<MetaPhoneInfo> {
  const { phoneNumberId, accessToken } = args
  const url = `${META_API_BASE}/${phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaError(response, `Meta API error: ${response.status}`)
  }
  return response.json()
}

// ============================================================
// Sending
// ============================================================

export interface SendTextMessageArgs {
  phoneNumberId: string
  accessToken: string
  to: string
  text: string
  /** Meta's message_id of the message being replied to. Adds a `context` field
   *  so WhatsApp renders the new message as a reply with a quote preview. */
  contextMessageId?: string
}

/**
 * Send a free-form WhatsApp text message.
 * Only works inside the 24-hour customer service window.
 */
export async function sendTextMessage(
  args: SendTextMessageArgs
): Promise<MetaSendResult> {
  const { phoneNumberId, accessToken, to, text, contextMessageId } = args
  const url = `${META_API_BASE}/${phoneNumberId}/messages`
  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: text },
  }
  if (contextMessageId) {
    body.context = { message_id: contextMessageId }
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaError(response, `Meta API error: ${response.status}`)
  }
  const data = await response.json()
  return { messageId: data.messages[0].id }
}

export interface SendTemplateMessageArgs {
  phoneNumberId: string
  accessToken: string
  to: string
  templateName: string
  language?: string
  params?: string[]
  /** Meta's message_id of the message being replied to. */
  contextMessageId?: string
  /**
   * Dynamic suffix for the template's URL button (sub_type=url at
   * button index 0). Meta appends this string to the template's base
   * URL configured in Business Manager — for a base of
   *   https://shop.com/login/
   * and a buttonUrlParam of `?uid=3&token=abc`, the customer's tap
   * resolves to `https://shop.com/login/?uid=3&token=abc`.
   *
   * Leave undefined for templates without a URL button or whose URL
   * button is fully static. Only the FIRST URL button (index 0) is
   * supported here — multi-button templates would need an array
   * shape, which no current automation requires.
   */
  buttonUrlParam?: string
  /**
   * Header component value. Required whenever the approved template has
   * a media header (image/video/document) or a text header that uses
   * a variable — without it Meta returns #132012 "Parameter format
   * does not match format in the created template".
   *
   * For media headers `content` is the HTTPS link Meta resolves at send
   * time (typically the same URL stored in `message_templates.header_content`
   * from sync). For text headers `content` is the substitution string
   * for {{1}} in the header text.
   */
  header?: {
    type: 'image' | 'video' | 'document' | 'text'
    /** Link (media headers) or substitution string (text headers). */
    content?: string
    /**
     * Durable alternative to `content` for media headers: a Meta media_id
     * obtained from uploadMedia. Preferred when the only source image is a
     * short-lived CDN URL (e.g. message_templates.header_content from sync),
     * since uploaded media_ids don't expire for sending. Ignored for text.
     */
    mediaId?: string
  }
}

/**
 * Send a pre-approved WhatsApp message template. Required outside
 * the 24-hour window and for any first-touch messaging.
 */
export async function sendTemplateMessage(
  args: SendTemplateMessageArgs
): Promise<MetaSendResult> {
  const {
    phoneNumberId,
    accessToken,
    to,
    templateName,
    language = 'en_US',
    params,
    contextMessageId,
    buttonUrlParam,
    header,
  } = args
  const url = `${META_API_BASE}/${phoneNumberId}/messages`

  const template: Record<string, unknown> = {
    name: templateName,
    language: { code: language },
  }

  // Header, body parameters and the URL button param sit in the SAME
  // `components` array — Meta orders them itself by `type`, but we still
  // push the header first to match how every Meta sample is written. A
  // template can have one, several, or none.
  const components: Record<string, unknown>[] = []
  if (header && header.type && (header.content || header.mediaId)) {
    if (header.type === 'text') {
      components.push({
        type: 'header',
        parameters: [{ type: 'text', text: header.content }],
      })
    } else {
      // image / video / document — the parameter key is the type itself
      // and its inner shape is a media object: `{ id }` (uploaded media,
      // durable) or `{ link }` (public/pre-signed HTTPS URL).
      const media = header.mediaId
        ? { id: header.mediaId }
        : { link: header.content }
      components.push({
        type: 'header',
        parameters: [{ type: header.type, [header.type]: media }],
      })
    }
  }
  if (params && params.length > 0) {
    components.push({
      type: 'body',
      parameters: params.map((p) => ({ type: 'text', text: String(p) })),
    })
  }
  if (buttonUrlParam && buttonUrlParam.length > 0) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: buttonUrlParam }],
    })
  }
  if (components.length > 0) {
    template.components = components
  }

  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template,
  }
  if (contextMessageId) {
    body.context = { message_id: contextMessageId }
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaError(response, `Meta API error: ${response.status}`)
  }
  const data = await response.json()
  return { messageId: data.messages[0].id }
}

// ============================================================
// Reactions
// ============================================================

export interface SendReactionMessageArgs {
  phoneNumberId: string
  accessToken: string
  to: string
  /** Meta's message_id of the message being reacted to. */
  targetMessageId: string
  /** Single emoji, or empty string to remove an existing reaction. */
  emoji: string
}

/**
 * Send a reaction (or removal) to a previously-exchanged message.
 * Empty `emoji` removes the reaction per Meta's spec.
 */
export async function sendReactionMessage(
  args: SendReactionMessageArgs
): Promise<MetaSendResult> {
  const { phoneNumberId, accessToken, to, targetMessageId, emoji } = args
  const url = `${META_API_BASE}/${phoneNumberId}/messages`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'reaction',
      reaction: { message_id: targetMessageId, emoji },
    }),
  })
  if (!response.ok) {
    await throwMetaError(response, `Meta API error: ${response.status}`)
  }
  const data = await response.json()
  return { messageId: data.messages[0].id }
}

// ============================================================
// Interactive (button replies + list messages)
// ============================================================
//
// Meta's two flavours of interactive message — used by the Flows
// engine to drive scripted chatbot menus. Caller passes plain
// JS values; helpers shape the Meta payload and enforce Meta's
// limits BEFORE the network call so the failure mode is a
// developer-facing error rather than a customer-facing one.

/**
 * Meta limits for interactive messages, hard-coded so violations
 * fail at build/save time rather than as a 400 from the Meta API
 * mid-conversation. See:
 *   https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-reply-buttons-messages
 *   https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-list-messages
 */
export const INTERACTIVE_LIMITS = {
  maxButtons: 3,
  buttonTitleMaxLength: 20,
  maxListSections: 10,
  maxListRowsTotal: 10,
  listRowTitleMaxLength: 24,
  listRowDescriptionMaxLength: 72,
  bodyMaxLength: 1024,
  footerMaxLength: 60,
  headerTextMaxLength: 60,
} as const

export interface InteractiveButton {
  /** Stable id sent back in the webhook when tapped (≤ 256 chars). */
  id: string
  /** Visible label (≤ 20 chars per Meta). */
  title: string
}

export interface SendInteractiveButtonsArgs {
  phoneNumberId: string
  accessToken: string
  to: string
  /** The body text — what the customer reads above the buttons. */
  bodyText: string
  /** Optional plain-text header (≤ 60 chars). */
  headerText?: string
  /** Optional grey footer line under the buttons (≤ 60 chars). */
  footerText?: string
  /** 1–3 buttons. Validated against Meta's limits before sending. */
  buttons: InteractiveButton[]
  /** Meta's message_id of the message being replied to (quote preview). */
  contextMessageId?: string
}

/**
 * Send an interactive message with up to 3 inline reply buttons. The
 * customer taps one and Meta delivers a webhook with
 * `messages[0].interactive.button_reply.id` set to the matching button.id.
 *
 * Validation throws BEFORE the network call so misconfigured flows
 * fail at save time, not during a live conversation.
 */
export async function sendInteractiveButtons(
  args: SendInteractiveButtonsArgs
): Promise<MetaSendResult> {
  const {
    phoneNumberId, accessToken, to,
    bodyText, headerText, footerText, buttons, contextMessageId,
  } = args
  validateInteractiveBody(bodyText)
  validateInteractiveHeaderFooter(headerText, footerText)
  if (buttons.length < 1 || buttons.length > INTERACTIVE_LIMITS.maxButtons) {
    throw new Error(
      `Interactive button message requires 1-${INTERACTIVE_LIMITS.maxButtons} buttons (got ${buttons.length}).`
    )
  }
  for (const btn of buttons) {
    if (!btn.id) throw new Error('Interactive button missing id.')
    if (!btn.title) throw new Error(`Interactive button "${btn.id}" missing title.`)
    if (btn.title.length > INTERACTIVE_LIMITS.buttonTitleMaxLength) {
      throw new Error(
        `Interactive button title "${btn.title}" exceeds ${INTERACTIVE_LIMITS.buttonTitleMaxLength} chars.`
      )
    }
  }

  const interactive: Record<string, unknown> = {
    type: 'button',
    body: { text: bodyText },
    action: {
      buttons: buttons.map((b) => ({
        type: 'reply',
        reply: { id: b.id, title: b.title },
      })),
    },
  }
  if (headerText) interactive.header = { type: 'text', text: headerText }
  if (footerText) interactive.footer = { text: footerText }

  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive,
  }
  if (contextMessageId) body.context = { message_id: contextMessageId }

  const url = `${META_API_BASE}/${phoneNumberId}/messages`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaError(response, `Meta API error: ${response.status}`)
  }
  const data = await response.json()
  return { messageId: data.messages[0].id }
}

export interface InteractiveListRow {
  /** Stable id sent back in the webhook when tapped (≤ 200 chars). */
  id: string
  /** Visible row title (≤ 24 chars per Meta). */
  title: string
  /** Optional secondary line shown under the title (≤ 72 chars). */
  description?: string
}

export interface InteractiveListSection {
  /** Optional section header shown above its rows. */
  title?: string
  rows: InteractiveListRow[]
}

export interface SendInteractiveListArgs {
  phoneNumberId: string
  accessToken: string
  to: string
  bodyText: string
  /** Label of the tap-to-expand button on the message bubble. */
  buttonLabel: string
  headerText?: string
  footerText?: string
  /**
   * 1–10 rows TOTAL across all sections. Meta caps the *total*, not
   * per-section. Validation enforces this before send.
   */
  sections: InteractiveListSection[]
  contextMessageId?: string
}

/**
 * Send an interactive message with a tap-to-expand list of selectable
 * rows. Use when there are more options than the 3-button limit allows.
 * Webhook arrives with `messages[0].interactive.list_reply.id` set to
 * the matching row.id.
 */
export async function sendInteractiveList(
  args: SendInteractiveListArgs
): Promise<MetaSendResult> {
  const {
    phoneNumberId, accessToken, to,
    bodyText, buttonLabel, headerText, footerText, sections, contextMessageId,
  } = args
  validateInteractiveBody(bodyText)
  validateInteractiveHeaderFooter(headerText, footerText)
  if (!buttonLabel) throw new Error('Interactive list requires a buttonLabel.')
  if (buttonLabel.length > INTERACTIVE_LIMITS.buttonTitleMaxLength) {
    throw new Error(
      `Interactive list buttonLabel "${buttonLabel}" exceeds ${INTERACTIVE_LIMITS.buttonTitleMaxLength} chars.`
    )
  }
  if (sections.length < 1 || sections.length > INTERACTIVE_LIMITS.maxListSections) {
    throw new Error(
      `Interactive list requires 1-${INTERACTIVE_LIMITS.maxListSections} sections (got ${sections.length}).`
    )
  }
  const totalRows = sections.reduce((sum, s) => sum + s.rows.length, 0)
  if (totalRows < 1 || totalRows > INTERACTIVE_LIMITS.maxListRowsTotal) {
    throw new Error(
      `Interactive list requires 1-${INTERACTIVE_LIMITS.maxListRowsTotal} rows total across all sections (got ${totalRows}).`
    )
  }
  const seenIds = new Set<string>()
  for (const section of sections) {
    for (const row of section.rows) {
      if (!row.id) throw new Error('Interactive list row missing id.')
      if (seenIds.has(row.id)) {
        throw new Error(`Interactive list has duplicate row id "${row.id}".`)
      }
      seenIds.add(row.id)
      if (!row.title) throw new Error(`Interactive list row "${row.id}" missing title.`)
      if (row.title.length > INTERACTIVE_LIMITS.listRowTitleMaxLength) {
        throw new Error(
          `Interactive list row title "${row.title}" exceeds ${INTERACTIVE_LIMITS.listRowTitleMaxLength} chars.`
        )
      }
      if (
        row.description &&
        row.description.length > INTERACTIVE_LIMITS.listRowDescriptionMaxLength
      ) {
        throw new Error(
          `Interactive list row description for "${row.id}" exceeds ${INTERACTIVE_LIMITS.listRowDescriptionMaxLength} chars.`
        )
      }
    }
  }

  const interactive: Record<string, unknown> = {
    type: 'list',
    body: { text: bodyText },
    action: {
      button: buttonLabel,
      sections: sections.map((s) => ({
        ...(s.title ? { title: s.title } : {}),
        rows: s.rows.map((r) => ({
          id: r.id,
          title: r.title,
          ...(r.description ? { description: r.description } : {}),
        })),
      })),
    },
  }
  if (headerText) interactive.header = { type: 'text', text: headerText }
  if (footerText) interactive.footer = { text: footerText }

  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive,
  }
  if (contextMessageId) body.context = { message_id: contextMessageId }

  const url = `${META_API_BASE}/${phoneNumberId}/messages`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaError(response, `Meta API error: ${response.status}`)
  }
  const data = await response.json()
  return { messageId: data.messages[0].id }
}

function validateInteractiveBody(bodyText: string): void {
  if (!bodyText) throw new Error('Interactive message requires bodyText.')
  if (bodyText.length > INTERACTIVE_LIMITS.bodyMaxLength) {
    throw new Error(
      `Interactive bodyText exceeds ${INTERACTIVE_LIMITS.bodyMaxLength} chars.`
    )
  }
}

function validateInteractiveHeaderFooter(
  headerText: string | undefined,
  footerText: string | undefined,
): void {
  if (headerText && headerText.length > INTERACTIVE_LIMITS.headerTextMaxLength) {
    throw new Error(
      `Interactive headerText exceeds ${INTERACTIVE_LIMITS.headerTextMaxLength} chars.`
    )
  }
  if (footerText && footerText.length > INTERACTIVE_LIMITS.footerMaxLength) {
    throw new Error(
      `Interactive footerText exceeds ${INTERACTIVE_LIMITS.footerMaxLength} chars.`
    )
  }
}

// ============================================================
// Media
// ============================================================

// WhatsApp media type (different from MIME type)
export type WaMediaType = 'image' | 'audio' | 'video' | 'document' | 'sticker'

export interface UploadMediaArgs {
  phoneNumberId: string
  accessToken: string
  fileBuffer: Buffer
  mimeType: string
  fileName: string
}

/**
 * Upload a local file to Meta's media server.
 * Returns the media_id to use in sendMediaMessage.
 * The ID is permanent and owned by the phone number — no expiry for sending.
 */
export async function uploadMedia(args: UploadMediaArgs): Promise<string> {
  const { phoneNumberId, accessToken, fileBuffer, mimeType, fileName } = args
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', mimeType)
  form.append('file', new Blob([fileBuffer.buffer as ArrayBuffer], { type: mimeType }), fileName)

  const response = await fetch(`${META_API_BASE}/${phoneNumberId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) {
    await throwMetaError(response, `Media upload failed: ${response.status}`)
  }
  const data = await response.json() as { id?: string }
  if (!data.id) throw new Error('No media_id in Meta upload response')
  return data.id
}

export interface SendMediaMessageArgs {
  phoneNumberId: string
  accessToken: string
  to: string
  mediaType: WaMediaType
  mediaId: string
  caption?: string
  filename?: string
  contextMessageId?: string
}

/**
 * Send an image / audio / video / document / sticker by Meta media_id.
 * caption is ignored for audio and sticker (Meta rejects it).
 * filename is only included for document (shows in chat bubble).
 */
export async function sendMediaMessage(
  args: SendMediaMessageArgs,
): Promise<MetaSendResult> {
  const {
    phoneNumberId,
    accessToken,
    to,
    mediaType,
    mediaId,
    caption,
    filename,
    contextMessageId,
  } = args

  const mediaPayload: Record<string, unknown> = { id: mediaId }
  if (caption && mediaType !== 'audio' && mediaType !== 'sticker') {
    mediaPayload.caption = caption
  }
  if (filename && mediaType === 'document') {
    mediaPayload.filename = filename
  }

  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: mediaType,
    [mediaType]: mediaPayload,
  }
  if (contextMessageId) {
    body.context = { message_id: contextMessageId }
  }

  const response = await fetch(`${META_API_BASE}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaError(response, `Media send failed: ${response.status}`)
  }
  const data = await response.json() as { messages?: Array<{ id: string }> }
  const messageId = data?.messages?.[0]?.id
  if (!messageId) throw new Error('No message ID in Meta send response')
  return { messageId }
}

export interface GetMediaUrlArgs {
  mediaId: string
  accessToken: string
}

/**
 * Resolve a media ID to Meta's (short-lived, authenticated) CDN URL
 * plus the MIME type. Step one of the media-proxy flow.
 */
export async function getMediaUrl(
  args: GetMediaUrlArgs
): Promise<{ url: string; mimeType: string }> {
  const { mediaId, accessToken } = args
  // Reject non-numeric ids before they reach a Graph API URL — an id
  // with slashes/query could otherwise steer the authenticated
  // request to a different Graph path.
  if (!isMetaMediaId(mediaId)) throw new Error('Invalid media id')
  const response = await fetch(`${META_API_BASE}/${mediaId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaError(response, `Media fetch failed: ${response.status}`)
  }
  const data = await response.json()
  if (!data.url) throw new Error('Media URL not found in Meta response')
  return { url: data.url, mimeType: data.mime_type || 'application/octet-stream' }
}

export interface DownloadMediaArgs {
  downloadUrl: string
  accessToken: string
  maxBytes?: number
}

/** WhatsApp media tops out at 100 MB (documents). */
export const META_MEDIA_MAX_BYTES = 100 * 1024 * 1024
const META_MEDIA_TIMEOUT_MS = 60_000
const META_MEDIA_STREAM_TIMEOUT_MS = 10 * 60_000
const META_MEDIA_MAX_REDIRECTS = 3
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export class MediaTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Media exceeds ${maxBytes} bytes`)
    this.name = 'MediaTooLargeError'
  }
}

/**
 * Fetch a Meta media URL with the access token. The URL comes from
 * Meta's media lookup, but it is still validated hop by hop: only
 * plain https on Meta media hosts (fbsbx.com / fbcdn.net /
 * whatsapp.net) ever receives the token, redirects are followed
 * manually (max 3, each re-validated), and the whole exchange is
 * time-boxed. Anything else throws before a request is made.
 */
async function fetchMetaMedia(
  downloadUrl: string,
  accessToken: string,
  signal: AbortSignal,
): Promise<Response> {
  let url = parseMetaMediaUrl(downloadUrl)
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
      signal,
    })
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location || redirects >= META_MEDIA_MAX_REDIRECTS) {
        throw new Error('Media download redirect could not be followed')
      }
      url = parseMetaMediaUrl(location, url.toString())
      continue
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`Media download failed: ${response.status}`)
    }
    return response
  }
}

function declaredContentLength(response: Response): number | null {
  const raw = response.headers.get('content-length')
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

async function readBodyCapped(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  const declared = declaredContentLength(response)
  if (declared !== null && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new MediaTooLargeError(maxBytes)
  }
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new MediaTooLargeError(maxBytes)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

function mediaContentType(response: Response): string {
  return response.headers.get('content-type') || 'application/octet-stream'
}

/**
 * Fetch the binary bytes for a media URL obtained from getMediaUrl.
 * Step two of the media-proxy flow. Buffered — prefer
 * openMediaStream for serving to a client.
 */
export async function downloadMedia(
  args: DownloadMediaArgs
): Promise<{ buffer: Buffer; contentType: string }> {
  const { accessToken, maxBytes = META_MEDIA_MAX_BYTES } = args
  const signal = AbortSignal.timeout(META_MEDIA_TIMEOUT_MS)
  const response = await fetchMetaMedia(args.downloadUrl, accessToken, signal)
  const buffer = await readBodyCapped(response, maxBytes)
  return { buffer, contentType: mediaContentType(response) }
}

export interface MediaStream {
  stream: ReadableStream<Uint8Array>
  contentType: string
  contentLength: number | null
}

function capStreamBytes(maxBytes: number): TransformStream<Uint8Array, Uint8Array> {
  let total = 0
  return new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > maxBytes) {
        controller.error(new MediaTooLargeError(maxBytes))
        return
      }
      controller.enqueue(chunk)
    },
  })
}

/**
 * Streaming variant of downloadMedia for the media proxy: pipes
 * Meta's response through a byte-capped stream instead of buffering
 * up to 100 MB per request. Headers must arrive within 60 s; the
 * body gets a generous 10-minute ceiling so slow clients can finish
 * a large document without holding the socket forever.
 */
export async function openMediaStream(args: DownloadMediaArgs): Promise<MediaStream> {
  const { accessToken, maxBytes = META_MEDIA_MAX_BYTES } = args
  const headersDeadline = new AbortController()
  const signal = AbortSignal.any([
    AbortSignal.timeout(META_MEDIA_STREAM_TIMEOUT_MS),
    headersDeadline.signal,
  ])
  const headersTimer = setTimeout(
    () => headersDeadline.abort(new DOMException('Media download timed out', 'TimeoutError')),
    META_MEDIA_TIMEOUT_MS,
  )

  let response: Response
  try {
    response = await fetchMetaMedia(args.downloadUrl, accessToken, signal)
  } finally {
    clearTimeout(headersTimer)
  }

  const declared = declaredContentLength(response)
  if (declared !== null && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new MediaTooLargeError(maxBytes)
  }

  const body =
    response.body ??
    new ReadableStream<Uint8Array>({
      start: (controller) => controller.close(),
    })

  return {
    stream: body.pipeThrough(capStreamBytes(maxBytes)),
    contentType: mediaContentType(response),
    // With content-encoding the declared length is the compressed
    // size, not what the client receives — don't forward it.
    contentLength: response.headers.has('content-encoding') ? null : declared,
  }
}
