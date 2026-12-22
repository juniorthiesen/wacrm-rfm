import type { SupabaseClient } from '@supabase/supabase-js'
import {
  daysAgoStart,
  lastNDayKeys,
  localDayKey,
  mondayIndex,
  startOfLocalDay,
} from './date-utils'
import type {
  ActivityItem,
  ConversationsSeriesPoint,
  MetricsBundle,
  PipelineDonutData,
  PipelineStageSlice,
  RepurchaseMetrics,
  ResponseTimeSummary,
} from './types'

// ------------------------------------------------------------
// Dashboard data loading. RLS scopes plain table queries to the
// signed-in user automatically. Aggregations over `messages`
// (conversations series, response time) and orders (repurchase)
// run set-based in Postgres via RPCs (migrations 038/059): a
// client-side select over raw messages is silently capped at
// 1000 rows by PostgREST, which flatlined the 30/90-day chart
// once a window held more than 1000 messages. If migration 059
// is not applied yet, the message widgets fall back to a fully
// paginated raw fetch, so deploying code before the migration
// is safe (just slower).
// ------------------------------------------------------------

type DB = SupabaseClient

// --- 1. Metric cards ---------------------------------------------------

export async function loadMetrics(db: DB): Promise<MetricsBundle> {
  const todayStart = startOfLocalDay().toISOString()
  const yesterdayStart = daysAgoStart(1).toISOString()

  const [
    openConvCur,
    newConvToday,
    newConvYesterday,
    newContactsToday,
    newContactsYesterday,
    openDeals,
    messagesToday,
    messagesYesterday,
  ] = await Promise.all([
    db.from('conversations').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    db
      .from('conversations')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'open')
      .gte('created_at', todayStart),
    db
      .from('conversations')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'open')
      .gte('created_at', yesterdayStart)
      .lt('created_at', todayStart),
    db.from('contacts').select('id', { count: 'exact', head: true }).gte('created_at', todayStart),
    db
      .from('contacts')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', yesterdayStart)
      .lt('created_at', todayStart),
    db.from('deals').select('value, status').eq('status', 'open'),
    // Outgoing = human agent + bot (automations, flows, AI agent,
    // broadcasts) — same definition the conversations chart uses.
    // Counting only 'agent' showed 0 on days the team sent nothing
    // by hand while automations sent dozens.
    db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .in('sender_type', ['agent', 'bot'])
      .gte('created_at', todayStart),
    db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .in('sender_type', ['agent', 'bot'])
      .gte('created_at', yesterdayStart)
      .lt('created_at', todayStart),
  ])

  const openDealsRows = (openDeals.data ?? []) as { value: number | null }[]
  const openDealsValue = openDealsRows.reduce((sum, d) => sum + (d.value ?? 0), 0)

  return {
    activeConversations: {
      current: openConvCur.count ?? 0,
      // "vs yesterday" on a current-state count has no clean answer
      // without snapshots — we show the delta in NEW open conversations
      // today vs yesterday. That's the business-meaningful daily signal.
      previous: (newConvToday.count ?? 0) - (newConvYesterday.count ?? 0),
    },
    newContactsToday: {
      current: newContactsToday.count ?? 0,
      previous: newContactsYesterday.count ?? 0,
    },
    openDealsValue,
    openDealsCount: openDealsRows.length,
    messagesSentToday: {
      current: messagesToday.count ?? 0,
      previous: messagesYesterday.count ?? 0,
    },
  }
}

// --- 1b. Repurchase KPIs ----------------------------------------------

// Unlike the other widgets, this aggregates ~45k orders, so it MUST run
// set-based in Postgres — a client-side select would be silently capped
// at 1000 rows by PostgREST. The repurchase_metrics() RPC (migration
// 038) does the whole thing and guards on auth.uid(); we pass the
// signed-in user's id explicitly to satisfy its param.
export async function loadRepurchaseMetrics(db: DB): Promise<RepurchaseMetrics> {
  const { data: userData } = await db.auth.getUser()
  const uid = userData.user?.id
  if (!uid) throw new Error('not authenticated')

  const { data, error } = await db.rpc('repurchase_metrics', { p_user_id: uid })
  if (error) throw error
  return data as RepurchaseMetrics
}

// --- 2. Conversations over time ---------------------------------------

export interface MessageRow {
  created_at: string
  sender_type: string
}

/** Pure bucketing used by the pre-059 fallback (and unit tests). */
export function bucketConversationsSeries(
  rows: MessageRow[],
  rangeDays: number,
): ConversationsSeriesPoint[] {
  const keys = lastNDayKeys(rangeDays)
  const buckets = new Map<string, { incoming: number; outgoing: number }>()
  for (const k of keys) buckets.set(k, { incoming: 0, outgoing: 0 })

  for (const row of rows) {
    const bucket = buckets.get(localDayKey(row.created_at))
    if (!bucket) continue
    if (row.sender_type === 'customer') bucket.incoming += 1
    else bucket.outgoing += 1 // agent + bot both count as outgoing
  }

  return keys.map((day) => ({ day, ...(buckets.get(day) ?? { incoming: 0, outgoing: 0 }) }))
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo'
  } catch {
    return 'America/Sao_Paulo'
  }
}

async function currentUserId(db: DB): Promise<string | null> {
  const { data } = await db.auth.getUser()
  return data.user?.id ?? null
}

/**
 * Fetch every row of a messages query page by page. PostgREST caps
 * a single response at 1000 rows, so anything aggregating raw
 * messages client-side MUST page with .range() — the unpaginated
 * version is what flatlined this chart.
 */
async function fetchAllMessageRows<T>(
  buildQuery: () => {
    range: (
      from: number,
      to: number,
    ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
  },
): Promise<T[]> {
  const PAGE = 1000
  const all: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await buildQuery().range(from, from + PAGE - 1)
    if (error) throw error
    const rows = data ?? []
    all.push(...rows)
    if (rows.length < PAGE) return all
  }
}

export async function loadConversationsSeries(
  db: DB,
  rangeDays: number,
): Promise<ConversationsSeriesPoint[]> {
  const uid = await currentUserId(db)
  if (uid) {
    const { data, error } = await db.rpc('dashboard_conversations_series', {
      p_user_id: uid,
      p_days: rangeDays,
      p_tz: browserTimeZone(),
    })
    if (!error && Array.isArray(data)) {
      const byDay = new Map(
        (data as { day: string; incoming: number; outgoing: number }[]).map(
          (r) => [r.day, r],
        ),
      )
      // Re-seed from local day keys so the shape is identical to
      // the fallback even if the RPC window and the browser clock
      // disagree by a day at the edges.
      return lastNDayKeys(rangeDays).map((day) => ({
        day,
        incoming: Number(byDay.get(day)?.incoming ?? 0),
        outgoing: Number(byDay.get(day)?.outgoing ?? 0),
      }))
    }
    // RPC missing (migration 059 not applied yet) or failed:
    // fall through to the paginated raw fetch below.
  }

  const start = daysAgoStart(rangeDays - 1).toISOString()
  const rows = await fetchAllMessageRows<MessageRow>(() =>
    db
      .from('messages')
      .select('created_at, sender_type')
      .gte('created_at', start)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }),
  )
  return bucketConversationsSeries(rows, rangeDays)
}

// --- 3. Pipeline donut -------------------------------------------------

export async function loadPipelineDonut(db: DB): Promise<PipelineDonutData> {
  const [stagesRes, dealsRes] = await Promise.all([
    db.from('pipeline_stages').select('id, name, color, pipeline_id, position').order('position'),
    db.from('deals').select('stage_id, value, status').eq('status', 'open'),
  ])

  const stages =
    (stagesRes.data ?? []) as { id: string; name: string; color: string }[]
  const deals = (dealsRes.data ?? []) as { stage_id: string; value: number | null }[]

  const byStage = new Map<string, { count: number; total: number }>()
  for (const d of deals) {
    const row = byStage.get(d.stage_id) ?? { count: 0, total: 0 }
    row.count += 1
    row.total += d.value ?? 0
    byStage.set(d.stage_id, row)
  }

  const slices: PipelineStageSlice[] = stages
    .map((s) => ({
      id: s.id,
      name: s.name,
      color: s.color || '#64748b',
      dealCount: byStage.get(s.id)?.count ?? 0,
      totalValue: byStage.get(s.id)?.total ?? 0,
    }))
    // Hide empty stages from the ring (but we'd still show them in the
    // legend if the user wanted a full breakdown — trimming keeps the
    // visual clean for the common case).
    .filter((s) => s.totalValue > 0 || s.dealCount > 0)

  return {
    stages: slices,
    totalValue: slices.reduce((sum, s) => sum + s.totalValue, 0),
  }
}

// --- 4. Response time by day of week ----------------------------------

export interface ResponseMessageRow extends MessageRow {
  conversation_id: string
}

export interface ResponseSample {
  customerAt: Date
  responseAt: Date
}

/**
 * Pair each first unreplied customer message with the next
 * agent/bot message in the same conversation. A customer burst
 * counts once. Rows must be ordered by conversation, then time.
 * Pure — used by the pre-059 fallback and unit tests; the RPC in
 * migration 059 implements the same pairing in SQL.
 */
export function pairResponseSamples(rows: ResponseMessageRow[]): ResponseSample[] {
  const samples: ResponseSample[] = []
  let currentConv = ''
  let pendingCustomer: Date | null = null
  for (const row of rows) {
    if (row.conversation_id !== currentConv) {
      currentConv = row.conversation_id
      pendingCustomer = null
    }
    const ts = new Date(row.created_at)
    if (row.sender_type === 'customer') {
      if (!pendingCustomer) pendingCustomer = ts
    } else if (pendingCustomer) {
      samples.push({ customerAt: pendingCustomer, responseAt: ts })
      pendingCustomer = null
    }
  }
  return samples
}

/** Pure summary used by the pre-059 fallback (and unit tests). */
export function summarizeResponseSamples(
  samples: ResponseSample[],
  now: Date = new Date(),
): ResponseTimeSummary {
  const thisWeekStart = startOfLocalDay(now)
  thisWeekStart.setDate(thisWeekStart.getDate() - mondayIndex(now))
  const lastWeekStart = new Date(thisWeekStart)
  lastWeekStart.setDate(lastWeekStart.getDate() - 7)

  const byDow = new Map<number, number[]>()
  for (let i = 0; i < 7; i++) byDow.set(i, [])
  const thisWeekMins: number[] = []
  const lastWeekMins: number[] = []

  for (const s of samples) {
    const diffMin = (s.responseAt.getTime() - s.customerAt.getTime()) / 60_000
    if (diffMin < 0) continue
    byDow.get(mondayIndex(s.customerAt))!.push(diffMin)
    if (s.customerAt >= thisWeekStart) {
      thisWeekMins.push(diffMin)
    } else if (s.customerAt >= lastWeekStart && s.customerAt < thisWeekStart) {
      lastWeekMins.push(diffMin)
    }
  }

  const avg = (arr: number[]) =>
    arr.length === 0 ? null : arr.reduce((a, b) => a + b, 0) / arr.length

  return {
    buckets: Array.from({ length: 7 }, (_, dow) => {
      const dowSamples = byDow.get(dow) ?? []
      return { dow, avgMinutes: avg(dowSamples), samples: dowSamples.length }
    }),
    thisWeekAvg: avg(thisWeekMins),
    lastWeekAvg: avg(lastWeekMins),
  }
}

interface ResponseTimeRpcResult {
  buckets: { dow: number; avg_minutes: number | null; samples: number }[]
  this_week_avg: number | null
  last_week_avg: number | null
}

export async function loadResponseTime(db: DB): Promise<ResponseTimeSummary> {
  const uid = await currentUserId(db)
  if (uid) {
    const { data, error } = await db.rpc('dashboard_response_time', {
      p_user_id: uid,
      p_tz: browserTimeZone(),
    })
    if (!error && data && Array.isArray((data as ResponseTimeRpcResult).buckets)) {
      const rpc = data as ResponseTimeRpcResult
      const byDow = new Map(rpc.buckets.map((b) => [b.dow, b]))
      return {
        buckets: Array.from({ length: 7 }, (_, dow) => ({
          dow,
          avgMinutes: byDow.get(dow)?.avg_minutes ?? null,
          samples: Number(byDow.get(dow)?.samples ?? 0),
        })),
        thisWeekAvg: rpc.this_week_avg,
        lastWeekAvg: rpc.last_week_avg,
      }
    }
    // RPC missing (migration 059 not applied yet) or failed:
    // fall through to the paginated raw fetch below.
  }

  // 14 days gives both "this week" + "last week" with enough
  // overlap if the user opens the dashboard late on a Monday.
  const fourteenDaysAgo = daysAgoStart(13).toISOString()
  const rows = await fetchAllMessageRows<ResponseMessageRow>(() =>
    db
      .from('messages')
      .select('conversation_id, sender_type, created_at')
      .gte('created_at', fourteenDaysAgo)
      .order('conversation_id', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }),
  )
  return summarizeResponseSamples(pairResponseSamples(rows))
}

// --- 5. Activity feed --------------------------------------------------

export async function loadActivity(db: DB, limit = 20): Promise<ActivityItem[]> {
  // Pull ~10 from each source (plenty of headroom after merge-sort),
  // then interleave by timestamp. The individual per-table limits
  // keep the payload small; the final limit is enforced after sort.
  const [msgs, contacts, deals, broadcasts, autoLogs] = await Promise.all([
    db
      .from('messages')
      .select('id, content_text, sender_type, created_at, conversation_id, conversations(contact_id, contacts(name, phone))')
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(10),
    db
      .from('contacts')
      .select('id, name, phone, created_at')
      .order('created_at', { ascending: false })
      .limit(10),
    db
      .from('deals')
      .select('id, title, updated_at, stage:pipeline_stages(name)')
      .order('updated_at', { ascending: false })
      .limit(10),
    db
      .from('broadcasts')
      .select('id, name, status, total_recipients, created_at')
      .order('created_at', { ascending: false })
      .limit(5),
    db
      .from('automation_logs')
      .select('id, trigger_event, status, created_at, automation:automations(name), contact:contacts(name, phone)')
      .order('created_at', { ascending: false })
      .limit(10),
  ])

  const items: ActivityItem[] = []

  // PostgREST returns nested selections as arrays by default, even when
  // the foreign key is 1:1. We normalise by taking [0] on each level.
  for (const m of (msgs.data ?? []) as unknown as Array<{
    id: string
    content_text: string | null
    created_at: string
    conversation_id: string
    conversations:
      | { contact_id: string | null; contacts: { name: string | null; phone: string }[] | { name: string | null; phone: string } | null }[]
      | { contact_id: string | null; contacts: { name: string | null; phone: string }[] | { name: string | null; phone: string } | null }
      | null
  }>) {
    const conv = Array.isArray(m.conversations) ? m.conversations[0] : m.conversations
    const contact = Array.isArray(conv?.contacts) ? conv?.contacts[0] : conv?.contacts
    const who = contact?.name || contact?.phone || ''
    items.push({
      id: `msg-${m.id}`,
      kind: 'message',
      text: `New message from ${who || 'Unknown'}`,
      at: m.created_at,
      href: `/inbox?c=${m.conversation_id}`,
      meta: { who: who || undefined }
    })
  }

  for (const c of (contacts.data ?? []) as Array<{ id: string; name: string | null; phone: string; created_at: string }>) {
    const who = c.name || c.phone
    items.push({
      id: `contact-${c.id}`,
      kind: 'contact',
      text: `New contact: ${who}`,
      at: c.created_at,
      href: '/contacts',
      meta: { who }
    })
  }

  for (const d of (deals.data ?? []) as unknown as Array<{
    id: string
    title: string
    updated_at: string
    stage: { name: string }[] | { name: string } | null
  }>) {
    const stage = Array.isArray(d.stage) ? d.stage[0] : d.stage
    items.push({
      id: `deal-${d.id}`,
      kind: 'deal',
      text: stage?.name
        ? `Deal "${d.title}" in ${stage.name}`
        : `Deal "${d.title}" updated`,
      at: d.updated_at,
      href: '/pipelines',
      meta: { title: d.title, stage: stage?.name || undefined }
    })
  }

  for (const b of (broadcasts.data ?? []) as Array<{
    id: string
    name: string
    status: string
    total_recipients: number
    created_at: string
  }>) {
    const label =
      b.status === 'sent'
        ? `sent to ${b.total_recipients} contacts`
        : `${b.status} (${b.total_recipients} recipients)`
    items.push({
      id: `broadcast-${b.id}`,
      kind: 'broadcast',
      text: `Broadcast "${b.name}" ${label}`,
      at: b.created_at,
      href: '/broadcasts',
      meta: { name: b.name, status: b.status, count: b.total_recipients }
    })
  }

  for (const l of (autoLogs.data ?? []) as unknown as Array<{
    id: string
    trigger_event: string
    status: string
    created_at: string
    automation: { name: string }[] | { name: string } | null
    contact: { name: string | null; phone: string }[] | { name: string | null; phone: string } | null
  }>) {
    const automation = Array.isArray(l.automation) ? l.automation[0] : l.automation
    const contact = Array.isArray(l.contact) ? l.contact[0] : l.contact
    const who = contact?.name || contact?.phone || ''
    const autoName = automation?.name || ''
    items.push({
      id: `auto-${l.id}`,
      kind: 'automation',
      text: `Automation "${autoName}" ${l.status === 'failed' ? 'failed for' : 'triggered for'} ${who || 'a contact'}`,
      at: l.created_at,
      meta: { name: autoName, who: who || undefined, status: l.status }
    })
  }

  return items
    .sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : 0))
    .slice(0, limit)
}
