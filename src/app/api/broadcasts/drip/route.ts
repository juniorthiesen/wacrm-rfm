import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendTemplateMessage, uploadMedia } from '@/lib/whatsapp/meta-api'
import { safeFetch } from '@/lib/webhooks/safe-fetch'
import type { TemplateButton } from '@/lib/whatsapp/template-header'
import {
  sanitizePhoneForMeta,
  isValidE164,
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils'

/**
 * Broadcast drip: drains snapshotted campaigns (broadcasts in status
 * 'sending') in small batches, respecting each campaign's daily_limit
 * (Meta's 24h business-initiated cap). Because the audience is frozen
 * in broadcast_recipients, the nightly RFM recalc can't disturb it.
 *
 * Run frequently (Vercel Cron hourly, or an external pinger). Each call
 * sends at most MAX_PER_RUN per campaign so it never approaches the
 * function timeout; the daily cap is enforced by counting sends in the
 * trailing 24h. Auth: 'Authorization: Bearer <CRON_SECRET>' (Vercel
 * Cron) or 'x-cron-secret'.
 */
// Fluid compute is enabled on this project (confirmed 2026-08-31), which
// raises the Hobby-plan max from 60s to 300s. Using 280s to leave headroom
// instead of running right up against the hard cap.
export const maxDuration = 280

/** Template header media: WhatsApp caps documents at 100 MB. */
const HEADER_MEDIA_MAX_BYTES = 100 * 1024 * 1024

async function readCappedHeaderBytes(response: Response): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > HEADER_MEDIA_MAX_BYTES) {
      await reader.cancel().catch(() => {})
      throw new Error('header media exceeds 100 MB')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

// Keep a run comfortably under maxDuration: at ~750ms/Meta-call (observed),
// 280s of sequential sends fits ~370; 300 leaves margin for per-campaign
// overhead (contact/config fetch, media-header re-upload). Split across
// active campaigns below so one large campaign can't starve the others.
const MAX_PER_RUN = 300

// Global per-contact frequency cap. When > 0, contacts who already received
// any broadcast from this user in the last N days are skipped (status →
// 'failed', error 'frequency_cap'). Set BROADCAST_FREQ_CAP_DAYS=7 in env
// to enable. Default 0 = no cap (preserves existing behaviour).
const FREQ_CAP_DAYS = Number(process.env.BROADCAST_FREQ_CAP_DAYS ?? '0')

interface ContactRow {
  id: string
  phone: string | null
  name: string | null
  opted_out: boolean | null
}

// Shape returned by the claim_broadcast_recipients RPC (migration 041).
interface ContactRef {
  id: string
  contact_id: string
}

function firstNameOf(name: string | null): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? ''
}

// Meta rejects template params with newlines/tabs/4+ spaces (#100).
function sanitizeParam(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, ' · ')
    .replace(/ {4,}/g, '   ')
    .trim()
}

/**
 * Resolve the campaign's template_variables ({"1":"{{customer.first_name}}",
 * …}) into a positional param array for one contact.
 */
function resolveParams(
  vars: Record<string, string> | null,
  contact: ContactRow,
): string[] {
  if (!vars) return []
  return Object.keys(vars)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => {
      const v = String(vars[k] ?? '')
        .replace(/\{\{\s*customer\.first_name\s*\}\}/g, firstNameOf(contact.name))
        .replace(/\{\{\s*customer\.name\s*\}\}/g, contact.name ?? '')
        .replace(/\{\{\s*customer\.phone\s*\}\}/g, contact.phone ?? '')
      return sanitizeParam(v)
    })
}

/**
 * Fill a template's stored body_text ({{1}}, {{2}}, …) with the same
 * positional params sent to Meta, so the inbox mirror message has real
 * text instead of an empty bubble.
 */
function renderTemplateBody(
  body: string | null | undefined,
  params: string[],
): string | null {
  if (!body) return null
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_match, n: string) => params[Number(n) - 1] ?? '')
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? process.env.AUTOMATION_CRON_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const authed =
    request.headers.get('authorization') === `Bearer ${secret}` ||
    request.headers.get('x-cron-secret') === secret
  if (!authed) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = supabaseAdmin()
  const { data: campaigns, error } = await admin
    .from('broadcasts')
    .select('id, user_id, template_name, template_language, template_variables, daily_limit')
    .eq('status', 'sending')
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const summary: Array<{ broadcast_id: string; sent: number; failed: number; done: boolean }> = []

  // Sends happen sequentially inside the per-campaign loop below, so with
  // multiple campaigns 'sending' at once, letting each claim the full
  // MAX_PER_RUN starves every campaign after the first — it alone can burn
  // the function's 60s budget (seen 2026-08-30: a 2nd campaign got 0 sends
  // across several runs while the 1st kept claiming 80). Split the run's
  // budget evenly across active campaigns so all of them make progress on
  // every tick; a single active campaign still gets the full MAX_PER_RUN.
  const perCampaignCap = Math.max(1, Math.floor(MAX_PER_RUN / Math.max(1, (campaigns ?? []).length)))

  for (const c of campaigns ?? []) {
    let sent = 0
    let failed = 0

    // Enforce the rolling-24h daily cap.
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count: sentToday } = await admin
      .from('broadcast_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('broadcast_id', c.id)
      .eq('status', 'sent')
      .gte('sent_at', since)

    const remaining = (c.daily_limit ?? 2000) - (sentToday ?? 0)
    if (remaining <= 0) {
      summary.push({ broadcast_id: c.id, sent: 0, failed: 0, done: false })
      continue
    }

    const batchSize = Math.min(perCampaignCap, remaining)
    // Claim the batch atomically (FOR UPDATE SKIP LOCKED) so a concurrent
    // drip run can never grab the same recipients and double-send. See
    // migration 041.
    const { data: pending } = await admin.rpc('claim_broadcast_recipients', {
      p_broadcast_id: c.id,
      p_limit: batchSize,
    })

    if (!pending || pending.length === 0) {
      // Nothing claimable this run. Only close the campaign when the queue
      // is TRULY empty — a concurrent run may be holding the last batch, so
      // we must not mark it 'sent' just because our claim came back empty.
      const { count: remainingPending } = await admin
        .from('broadcast_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('broadcast_id', c.id)
        .eq('status', 'pending')
      if ((remainingPending ?? 0) === 0) {
        await admin.from('broadcasts').update({ status: 'sent' }).eq('id', c.id)
        summary.push({ broadcast_id: c.id, sent: 0, failed: 0, done: true })
      } else {
        summary.push({ broadcast_id: c.id, sent: 0, failed: 0, done: false })
      }
      continue
    }

    // One round-trip for the WhatsApp config and the batch's contacts.
    const { data: config } = await admin
      .from('whatsapp_config')
      .select('access_token, phone_number_id')
      .eq('user_id', c.user_id)
      .single()
    if (!config?.access_token) {
      summary.push({ broadcast_id: c.id, sent: 0, failed: pending.length, done: false })
      continue
    }
    const accessToken = decrypt(config.access_token)

    // Resolve a media header to a durable media_id ONCE per campaign run.
    // Templates with an image/video/document header require a header
    // component on every send (else Meta #132012). The stored
    // header_content is a short-lived WhatsApp CDN URL, so we re-upload it
    // to get a media_id that doesn't expire for sending.
    let headerParam:
      | { type: 'image' | 'video' | 'document'; mediaId: string }
      | undefined
    const { data: tpl } = await admin
      .from('message_templates')
      .select('header_type, header_content, body_text, buttons')
      .eq('user_id', c.user_id)
      .eq('name', c.template_name)
      .eq('language', c.template_language)
      .maybeSingle()
    if (
      tpl?.header_type &&
      ['image', 'video', 'document'].includes(tpl.header_type) &&
      tpl.header_content
    ) {
      try {
        // Stored header URL is operator/Meta-influenced: SSRF-guarded
        // with re-checked redirects, and the body is capped while
        // streaming instead of buffered unbounded.
        const imgRes = await safeFetch(tpl.header_content as string, {
          signal: AbortSignal.timeout(15_000),
        })
        if (!imgRes.ok) throw new Error(`header fetch ${imgRes.status}`)
        const buf = await readCappedHeaderBytes(imgRes)
        const mime = imgRes.headers.get('content-type') || 'image/jpeg'
        const mediaId = await uploadMedia({
          phoneNumberId: config.phone_number_id,
          accessToken,
          fileBuffer: buf,
          mimeType: mime,
          fileName: 'header',
        })
        headerParam = {
          type: tpl.header_type as 'image' | 'video' | 'document',
          mediaId,
        }
      } catch (err) {
        console.error('[broadcast-drip] header media resolve failed:', err)
        // Fall through without a header — the per-recipient send will then
        // fail with #132012 and be marked failed, surfacing the problem
        // instead of silently sending a broken message.
      }
    }

    const { data: contacts } = await admin
      .from('contacts')
      .select('id, phone, name, opted_out')
      .in('id', (pending as ContactRef[]).map((p) => p.contact_id))
    const byId = new Map<string, ContactRow>(
      ((contacts ?? []) as ContactRow[]).map((ct) => [ct.id, ct]),
    )
    const vars = (c.template_variables as Record<string, string> | null) ?? null

    // Frequency cap: one batch lookup to find contacts recently messaged by
    // this user across ALL their campaigns. Avoids N individual queries.
    const cappedContactIds = new Set<string>()
    if (FREQ_CAP_DAYS > 0) {
      const capSince = new Date(Date.now() - FREQ_CAP_DAYS * 24 * 60 * 60 * 1000).toISOString()
      const batchContactIds = (pending as ContactRef[]).map((p) => p.contact_id)
      // Step 1: broadcast ids belonging to this user (excluding the current one
      // so a contact can always appear in the campaign they were already queued for).
      const { data: userBroadcasts } = await admin
        .from('broadcasts')
        .select('id')
        .eq('user_id', c.user_id)
        .neq('id', c.id)
      const userBroadcastIds = (userBroadcasts ?? []).map((b) => b.id as string)
      if (userBroadcastIds.length > 0) {
        const { data: recent } = await admin
          .from('broadcast_recipients')
          .select('contact_id')
          .in('broadcast_id', userBroadcastIds)
          .in('contact_id', batchContactIds)
          .gte('sent_at', capSince)
        for (const r of recent ?? []) cappedContactIds.add(r.contact_id as string)
      }
    }

    // Batch-fetch existing conversations for this batch's contacts so the
    // per-recipient loop below doesn't issue an extra lookup query per
    // send — only a genuinely new contact needs an insert.
    const { data: convosForBatch } = await admin
      .from('conversations')
      .select('id, contact_id')
      .eq('user_id', c.user_id)
      .in('contact_id', (pending as ContactRef[]).map((p) => p.contact_id))
    const conversationByContact = new Map<string, string>(
      (convosForBatch ?? []).map((cv) => [cv.contact_id as string, cv.id as string]),
    )

    for (const row of pending) {
      if (cappedContactIds.has(row.contact_id as string)) {
        await admin
          .from('broadcast_recipients')
          .update({ status: 'failed', error_message: 'frequency_cap' })
          .eq('id', row.id)
        failed++
        continue
      }

      const contact = byId.get(row.contact_id as string)

      // Contact opted out (e.g. replied "SAIR") after this campaign's
      // recipients were already snapshotted — audience filters at
      // build-time can't catch that, so this is the last line of defense.
      if (contact?.opted_out) {
        await admin
          .from('broadcast_recipients')
          .update({ status: 'failed', error_message: 'opted_out' })
          .eq('id', row.id)
        failed++
        continue
      }

      const sanitized = contact?.phone ? sanitizePhoneForMeta(contact.phone) : ''
      if (!contact || !isValidE164(sanitized)) {
        await admin
          .from('broadcast_recipients')
          .update({ status: 'failed', error_message: 'invalid or missing phone' })
          .eq('id', row.id)
        failed++
        continue
      }

      const params = resolveParams(vars, contact)
      let messageId: string | null = null
      let lastError = 'send failed'
      for (const variant of phoneVariants(sanitized)) {
        try {
          const r = await sendTemplateMessage({
            phoneNumberId: config.phone_number_id,
            accessToken,
            to: variant,
            templateName: c.template_name,
            language: c.template_language || 'pt_BR',
            params,
            header: headerParam,
          })
          messageId = r.messageId
          break
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err)
          if (!isRecipientNotAllowedError(lastError)) break
        }
      }

      if (messageId) {
        await admin
          .from('broadcast_recipients')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString(),
            whatsapp_message_id: messageId,
          })
          .eq('id', row.id)
        sent++

        // Mirror the send into the inbox. Previously the drip only ever
        // touched broadcast_recipients, so when a contact replied to a
        // campaign message the conversation thread had no record of what
        // they were replying to. Best-effort: the WhatsApp send already
        // succeeded, so a bookkeeping failure here shouldn't fail the
        // recipient or block the batch.
        try {
          let conversationId = conversationByContact.get(contact.id)
          if (!conversationId) {
            const { data: createdConv, error: convErr } = await admin
              .from('conversations')
              .insert({ user_id: c.user_id, contact_id: contact.id })
              .select('id')
              .single()
            if (convErr || !createdConv) {
              throw convErr ?? new Error('no conversation row returned')
            }
            conversationId = createdConv.id as string
            conversationByContact.set(contact.id, conversationId)
          }

          const bodyText = renderTemplateBody(tpl?.body_text as string | null, params)
          await admin.from('messages').insert({
            conversation_id: conversationId,
            sender_type: 'bot',
            content_type: 'template',
            content_text: bodyText,
            template_name: c.template_name,
            template_buttons: (tpl?.buttons as TemplateButton[] | null) ?? null,
            message_id: messageId,
            status: 'sent',
          })
          await admin
            .from('conversations')
            .update({
              last_message_text: bodyText ?? `[template:${c.template_name}]`,
              last_message_at: new Date().toISOString(),
              last_message_sender_type: 'bot',
              updated_at: new Date().toISOString(),
            })
            .eq('id', conversationId)
        } catch (err) {
          console.error('[broadcast-drip] inbox mirror failed:', err)
        }
      } else {
        await admin
          .from('broadcast_recipients')
          .update({ status: 'failed', error_message: lastError })
          .eq('id', row.id)
        failed++
      }
    }

    // Bump the campaign's sent_count and close it out if nothing is left.
    if (sent > 0) {
      const { count: total } = await admin
        .from('broadcast_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('broadcast_id', c.id)
        .eq('status', 'sent')
      await admin.from('broadcasts').update({ sent_count: total ?? 0 }).eq('id', c.id)
    }
    const { count: stillPending } = await admin
      .from('broadcast_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('broadcast_id', c.id)
      .eq('status', 'pending')
    const done = (stillPending ?? 0) === 0
    if (done) {
      await admin.from('broadcasts').update({ status: 'sent' }).eq('id', c.id)
    }

    summary.push({ broadcast_id: c.id, sent, failed, done })
  }

  return NextResponse.json({ campaigns: summary.length, summary })
}
