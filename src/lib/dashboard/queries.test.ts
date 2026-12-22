import { describe, expect, it } from 'vitest'
import {
  bucketConversationsSeries,
  loadConversationsSeries,
  loadMetrics,
  loadResponseTime,
  pairResponseSamples,
  summarizeResponseSamples,
  type MessageRow,
  type ResponseMessageRow,
} from './queries'
import { lastNDayKeys, localDayKey } from './date-utils'

// Minimal Supabase stub: records filters, serves count-head queries
// and .range() pages over an in-memory messages table, and lets
// each test decide what rpc() returns.
function fakeDb(opts: {
  messages?: (MessageRow & { conversation_id?: string; id?: string })[]
  rpc?: (name: string) => { data: unknown; error: { message: string } | null }
}) {
  const messages = opts.messages ?? []
  const calls: { table: string; filters: [string, unknown][] }[] = []

  function builder(table: string) {
    const filters: [string, unknown][] = []
    calls.push({ table, filters })
    const b: Record<string, unknown> = {}
    const chain =
      (op: string) =>
      (...args: unknown[]) => {
        filters.push([op, args])
        return b
      }
    for (const op of ['select', 'eq', 'in', 'gte', 'lt', 'order']) {
      b[op] = chain(op)
    }
    const matching = () =>
      messages.filter((m) =>
        filters.every(([op, args]) => {
          const [col, val] = args as [string, unknown]
          if (op === 'eq') return (m as unknown as Record<string, unknown>)[col] === val
          if (op === 'in')
            return (val as unknown[]).includes(
              (m as unknown as Record<string, unknown>)[col],
            )
          if (op === 'gte') return String(m.created_at) >= String(val)
          if (op === 'lt') return String(m.created_at) < String(val)
          return true
        }),
      )
    b.range = (from: number, to: number) =>
      Promise.resolve({
        data: table === 'messages' ? matching().slice(from, to + 1) : [],
        error: null,
      })
    // Awaitable for count-head and plain selects.
    b.then = (resolve: (v: unknown) => void) =>
      resolve({
        data: table === 'messages' ? matching() : [],
        count: table === 'messages' ? matching().length : 0,
        error: null,
      })
    return b
  }

  return {
    calls,
    db: {
      auth: {
        getUser: () =>
          Promise.resolve({ data: { user: { id: 'user-1' } } }),
      },
      rpc: (name: string) =>
        Promise.resolve(
          opts.rpc?.(name) ?? {
            data: null,
            error: { message: 'function does not exist' },
          },
        ),
      from: builder,
    } as never,
  }
}

function msg(daysAgo: number, sender: string, hour = 12): MessageRow {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  d.setHours(hour, 0, 0, 0)
  return { created_at: d.toISOString(), sender_type: sender }
}

describe('bucketConversationsSeries', () => {
  it('counts customer as incoming and agent+bot as outgoing, zero-filling empty days', () => {
    const series = bucketConversationsSeries(
      [msg(0, 'customer'), msg(0, 'agent'), msg(0, 'bot'), msg(2, 'customer')],
      3,
    )
    expect(series.map((p) => p.day)).toEqual(lastNDayKeys(3))
    expect(series[2]).toMatchObject({ incoming: 1, outgoing: 2 })
    expect(series[1]).toMatchObject({ incoming: 0, outgoing: 0 })
    expect(series[0]).toMatchObject({ incoming: 1, outgoing: 0 })
  })
})

describe('loadConversationsSeries', () => {
  it('uses the RPC when migration 059 is applied', async () => {
    const today = localDayKey(new Date())
    const { db } = fakeDb({
      rpc: () => ({
        data: [{ day: today, incoming: 8, outgoing: 91 }],
        error: null,
      }),
    })
    const series = await loadConversationsSeries(db, 30)
    expect(series).toHaveLength(30)
    expect(series[29]).toEqual({ day: today, incoming: 8, outgoing: 91 })
    expect(series[0].incoming).toBe(0)
  })

  it('falls back to a paginated fetch past the 1000-row cap when the RPC is missing', async () => {
    // 2,500 messages: the old unpaginated query would only ever
    // see the oldest 1000 and recent days would render as zero.
    const messages: MessageRow[] = []
    for (let i = 0; i < 1500; i++) messages.push(msg(20, 'bot'))
    for (let i = 0; i < 1000; i++) messages.push(msg(0, 'customer'))
    const { db } = fakeDb({ messages })
    const series = await loadConversationsSeries(db, 30)
    expect(series[29].incoming).toBe(1000)
    expect(series[9].outgoing).toBe(1500)
  })
})

describe('pairResponseSamples + summarizeResponseSamples', () => {
  const row = (
    conv: string,
    sender: string,
    iso: string,
  ): ResponseMessageRow => ({
    conversation_id: conv,
    sender_type: sender,
    created_at: iso,
  })

  it('pairs a customer burst once with the next outbound, per conversation', () => {
    const samples = pairResponseSamples([
      row('a', 'bot', '2026-12-14T09:00:00'), // greeting, no pending
      row('a', 'customer', '2026-12-14T10:00:00'),
      row('a', 'customer', '2026-12-14T10:05:00'), // burst, ignored
      row('a', 'agent', '2026-12-14T10:30:00'),
      row('a', 'customer', '2026-12-14T11:00:00'), // never answered
      row('b', 'customer', '2026-12-14T10:00:00'),
      row('b', 'bot', '2026-12-14T10:10:00'),
    ])
    expect(samples).toHaveLength(2)
    const summary = summarizeResponseSamples(
      samples,
      new Date('2026-12-20T12:00:00'), // Sunday; samples on Mon 14th
    )
    expect(summary.buckets[0]).toEqual({
      dow: 0,
      avgMinutes: 20, // (30 + 10) / 2
      samples: 2,
    })
    expect(summary.thisWeekAvg).toBe(20)
    expect(summary.lastWeekAvg).toBeNull()
  })
})

describe('loadResponseTime', () => {
  it('maps the RPC jsonb into the summary shape', async () => {
    const { db } = fakeDb({
      rpc: () => ({
        data: {
          buckets: [{ dow: 0, avg_minutes: 42.5, samples: 3 }],
          this_week_avg: 42.5,
          last_week_avg: null,
        },
        error: null,
      }),
    })
    const summary = await loadResponseTime(db)
    expect(summary.buckets).toHaveLength(7)
    expect(summary.buckets[0]).toEqual({
      dow: 0,
      avgMinutes: 42.5,
      samples: 3,
    })
    expect(summary.buckets[6]).toEqual({
      dow: 6,
      avgMinutes: null,
      samples: 0,
    })
    expect(summary.thisWeekAvg).toBe(42.5)
  })
})

describe('loadMetrics messages-sent card', () => {
  it('counts agent + bot as sent today', async () => {
    const { db } = fakeDb({
      messages: [
        msg(0, 'bot'),
        msg(0, 'bot'),
        msg(0, 'agent'),
        msg(0, 'customer'),
        msg(1, 'bot'),
      ],
    })
    const metrics = await loadMetrics(db)
    expect(metrics.messagesSentToday.current).toBe(3)
    expect(metrics.messagesSentToday.previous).toBe(1)
  })
})
