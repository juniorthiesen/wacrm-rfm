import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { extractKnowledgeCandidate } from '@/lib/ai/learning'
import { createLearningCandidate } from '@/lib/ai/learning-queries'
import {
  isLexicalDuplicate,
  MineBatchTracker,
  parseMineBatchParams,
  type PendingCandidateText,
} from '@/lib/ai/learning-mining'
import { loadAgent, loadProviderKeyDecrypted } from '@/lib/ai/queries'
import { getProvider } from '@/lib/ai/providers'
import { generateEmbedding, toPgVector } from '@/lib/ai/embeddings'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'

/**
 * POST /api/ai/learning-queue/mine-batch
 *
 * Batch counterpart to /extract: instead of one operator-picked pair,
 * pulls the next batch (customer question, human reply) pairs from
 * the conversation history (via the find_reply_pairs RPC, migration
 * 050/051) and runs the same extractor on each. Meant to be called
 * repeatedly by the client, feeding back `next_since` each time,
 * until it comes back null or the pair cap is reached.
 *
 * Body: { since?: string | null, max_pairs?: number }
 *   since     — ISO timestamp cursor; omit/null starts from the
 *               beginning of history. The pilot UI sends
 *               now-minus-N-days so mining is bounded to a period.
 *   max_pairs — cap for THIS call (default 500, 1..5000). The client
 *               sends its remaining budget each call; the effective
 *               batch is min(10, max_pairs) so the total never
 *               overshoots. `cap_reached: true` in the response
 *               means the cap was hit with history still remaining.
 *
 * On the first pair error the batch stops and returns
 * `stopped_on_error: true` + `errors`/`first_error`, with
 * `next_since` pointing at the last completed pair so the failed
 * pair is retried on a later run instead of being skipped forever
 * (2026-12-23: a 50-pair batch timed out at 280s, zero progress,
 * error invisible in the UI).
 *
 * A candidate is only enqueued if it both (a) looks like a reusable
 * fact per the existing extractor, and (b) isn't already covered by
 * an approved KB entry (embedding), by a pending queue candidate
 * (lexical — the queue stores no embedding), or by another candidate
 * queued in this same run. Dedup is required here because the same
 * recurring question can appear hundreds of times across a long
 * history, and the approval queue UI has no bulk/duplicate handling.
 *
 * Everything persisted is anonymized and contact_id is never stored
 * (see createLearningCandidate / extractKnowledgeCandidate).
 */

// Fluid compute is enabled on this project (see src/app/api/broadcasts/drip/route.ts)
// — Hobby allows up to 300s. Batches are 10 pairs with per-call
// provider timeouts and stop-on-first-error, so a call should finish
// far below this; 280s is only a backstop.
export const maxDuration = 280

// 0.90 was too strict in practice — the extractor re-runs on the same
// underlying pair produce slightly different wording each time (LLM,
// not a copy of the input), so the exact same fact re-queued as a
// "duplicate" scored well below 0.90. Lowered after confirming the
// same 2 facts kept reappearing after approval (2026-09-01).
const DUPLICATE_THRESHOLD = 0.82
// 10-pair batches mean ~50 calls for a 500-pair pilot.
const RL_LIMIT = 60
const RL_WINDOW_MS = 60_000
// Pending candidates fetched once per call for lexical dedupe.
const PENDING_DEDUPE_LIMIT = 200

interface ReplyPair {
  contact_id: string | null
  customer_text: string
  agent_text: string
  agent_message_id: string
  agent_created_at: string
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

export async function POST(req: Request) {
  const db = await createClient()
  const {
    data: { user },
  } = await db.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rl = checkRateLimit(`ai-learning-mine:${user.id}`, {
    limit: RL_LIMIT,
    windowMs: RL_WINDOW_MS,
  })
  if (!rl.success) return rateLimitResponse(rl)

  let body: unknown = {}
  try {
    body = await req.json()
  } catch {
    // No body on the first call is fine — defaults apply.
  }

  const params = parseMineBatchParams(body)
  if (!params.ok) {
    return NextResponse.json(
      { error: 'invalid_params', detail: params.error },
      { status: 400 },
    )
  }

  const agent = await loadAgent(db)
  if (!agent) {
    return NextResponse.json({ error: 'agent_not_configured' }, { status: 409 })
  }

  // Pre-check configuration ONCE, before any pair work: a missing /
  // undecryptable key or an unimplemented provider must fail fast
  // with one clear error, not as N swallowed per-pair failures.
  const apiKey = await loadProviderKeyDecrypted(db, agent.provider)
  if (!apiKey) {
    return NextResponse.json(
      {
        error: 'provider_key_missing',
        detail: `No decryptable API key for provider "${agent.provider}". Open Settings → Agente IA.`,
      },
      { status: 409 },
    )
  }
  try {
    getProvider(agent.provider, apiKey, { appName: 'wacrm' })
  } catch (e) {
    return NextResponse.json(
      {
        error: 'provider_not_supported',
        detail: e instanceof Error ? e.message : String(e),
      },
      { status: 409 },
    )
  }

  const { data: pairs, error: pairsError } = await db.rpc('find_reply_pairs', {
    p_user_id: user.id,
    p_since: params.since,
    p_limit: params.batchSize,
  })
  if (pairsError) {
    return NextResponse.json({ error: pairsError.message }, { status: 500 })
  }

  const pairList = (pairs ?? []) as ReplyPair[]

  // Contact names for masking, in ONE batched query for the whole
  // batch (never N+1, never persisted). Non-fatal on failure:
  // structured PII is masked regardless.
  const nameByContactId = new Map<string, string>()
  const contactIds = [
    ...new Set(
      pairList.map((p) => p.contact_id).filter((id): id is string => !!id),
    ),
  ]
  if (contactIds.length > 0) {
    const { data: contacts, error: contactsError } = await db
      .from('contacts')
      .select('id, name')
      .in('id', contactIds)
    if (contactsError) {
      console.error(
        '[mine-batch] contact name lookup failed:',
        contactsError.message,
      )
    }
    for (const c of (contacts ?? []) as { id: string; name: string | null }[]) {
      if (c.name) nameByContactId.set(c.id, c.name)
    }
  }

  // Pending queue snapshot for lexical dedupe — one bounded query
  // per call, no LLM/embedding cost. Non-fatal on failure (the
  // approved-KB embedding dedupe below still runs), but logged.
  let pending: PendingCandidateText[] = []
  const { data: pendingRows, error: pendingError } = await db
    .from('ai_learning_queue')
    .select('suggested_title, suggested_content')
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(PENDING_DEDUPE_LIMIT)
  if (pendingError) {
    console.error(
      '[mine-batch] pending dedupe fetch failed:',
      pendingError.message,
    )
  } else {
    pending = (pendingRows ?? []) as PendingCandidateText[]
  }

  const tracker = new MineBatchTracker(params.since)
  const seenEmbeddings: number[][] = []

  for (const pair of pairList) {
    const names =
      pair.contact_id && nameByContactId.has(pair.contact_id)
        ? [nameByContactId.get(pair.contact_id) as string]
        : []

    let candidate
    try {
      const result = await extractKnowledgeCandidate(db, {
        customerQuestion: pair.customer_text,
        humanReply: pair.agent_text,
        names,
      })
      candidate = result.candidate
    } catch (e) {
      // Stop the batch: the cursor stays before this pair so a
      // later run retries it, and the error reaches the operator
      // instead of being swallowed (see MineBatchTracker).
      const message = e instanceof Error ? e.message : String(e)
      console.error('[mine-batch] extraction failed:', message)
      tracker.recordError(`extraction: ${message}`)
      break
    }

    if (!candidate) {
      tracker.recordOutcome('no_fact', pair.agent_created_at)
      continue
    }

    // Cheap lexical dedupe against pending candidates (including
    // ones queued earlier in this call) before paying for an
    // embedding. The queue stores no embedding, so this is the only
    // cross-run guard against re-queueing a still-pending fact.
    if (isLexicalDuplicate(candidate.title, candidate.content, pending)) {
      tracker.recordOutcome('duplicate', pair.agent_created_at)
      continue
    }

    let embedding: number[]
    try {
      // Same "title\n\ncontent" shape the approve route embeds
      // (learning-queue/[id]/approve/route.ts) so the same underlying
      // fact embeds near-identically whichever path produced it.
      const result = await generateEmbedding(
        db,
        `${candidate.title}\n\n${candidate.content}`,
      )
      embedding = result.embedding
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error('[mine-batch] embedding failed:', message)
      tracker.recordError(`embedding: ${message}`)
      break
    }

    // Dedup against already-approved KB entries.
    const { data: matches, error: matchError } = await db.rpc(
      'match_ai_knowledge',
      {
        query_embedding: toPgVector(embedding),
        match_count: 1,
        match_threshold: 0,
      },
    )
    if (matchError) {
      // Don't queue a candidate whose dedup check didn't run, and
      // don't skip the pair either — stop and surface it.
      console.error('[mine-batch] dedup match failed:', matchError.message)
      tracker.recordError(`dedup_match: ${matchError.message}`)
      break
    }
    const topMatch = ((matches ?? []) as { similarity: number }[])[0]
    if (topMatch && topMatch.similarity >= DUPLICATE_THRESHOLD) {
      tracker.recordOutcome('duplicate', pair.agent_created_at)
      continue
    }

    // Dedup against candidates already queued earlier in this same
    // run — the same recurring question can appear hundreds of times
    // in a long history, and ai_learning_queue doesn't store
    // embeddings to check against on a future run anyway.
    const dupInRun = seenEmbeddings.some(
      (e) => cosineSimilarity(e, embedding) >= DUPLICATE_THRESHOLD,
    )
    if (dupInRun) {
      tracker.recordOutcome('duplicate', pair.agent_created_at)
      continue
    }

    try {
      await createLearningCandidate(db, {
        agent_id: agent.id,
        source_excerpt: `Q: ${pair.customer_text}\nA: ${pair.agent_text}`,
        suggested_title: candidate.title,
        suggested_content: candidate.content,
        names,
      })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error('[mine-batch] enqueue failed:', message)
      tracker.recordError(`enqueue: ${message}`)
      break
    }
    seenEmbeddings.push(embedding)
    pending.push({
      suggested_title: candidate.title,
      suggested_content: candidate.content,
    })
    tracker.recordOutcome('queued', pair.agent_created_at)
  }

  const summary = tracker.summary(
    pairList.length,
    params.batchSize,
    params.maxPairs,
  )
  return NextResponse.json({ ...summary, max_pairs: params.maxPairs })
}
