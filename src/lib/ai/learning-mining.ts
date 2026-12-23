/**
 * Pure helpers for the mine-batch endpoint: request validation
 * (period cursor + pair cap) and cheap lexical dedupe against the
 * pending queue. Kept out of the route file so both are unit-testable
 * (Next route modules may only export handlers/config).
 */

export const MINE_BATCH_SIZE = 50
export const MINE_DEFAULT_MAX_PAIRS = 500
export const MINE_MAX_PAIRS_LIMIT = 5000

export type MineBatchParams =
  | {
      ok: true
      /** ISO cursor, or null to start from the beginning. */
      since: string | null
      /** Cap for this call; the client sends the remaining budget. */
      maxPairs: number
      /** Effective batch: min(MINE_BATCH_SIZE, maxPairs). */
      batchSize: number
    }
  | { ok: false; error: string }

/**
 * Validate the mine-batch body { since?, max_pairs? }.
 *
 * - since: omitted/null = start of history; otherwise a valid ISO
 *   timestamp not in the future.
 * - max_pairs: omitted = MINE_DEFAULT_MAX_PAIRS; otherwise an
 *   integer in 1..MINE_MAX_PAIRS_LIMIT. This is the cap for THIS
 *   call — the client decrements its remaining budget and sends it
 *   again on the next call, so the server never processes more than
 *   the operator asked for in total.
 */
export function parseMineBatchParams(
  body: unknown,
  now: Date = new Date(),
): MineBatchParams {
  if (body == null) body = {}
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'body must be an object' }
  }
  const b = body as Record<string, unknown>

  let since: string | null = null
  if (b.since !== undefined && b.since !== null) {
    if (typeof b.since !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(b.since)) {
      return { ok: false, error: 'since must be an ISO timestamp or null' }
    }
    const parsed = new Date(b.since)
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: 'since must be an ISO timestamp or null' }
    }
    if (parsed.getTime() > now.getTime()) {
      return { ok: false, error: 'since must not be in the future' }
    }
    since = parsed.toISOString()
  }

  let maxPairs = MINE_DEFAULT_MAX_PAIRS
  if (b.max_pairs !== undefined) {
    if (
      typeof b.max_pairs !== 'number' ||
      !Number.isInteger(b.max_pairs) ||
      b.max_pairs < 1 ||
      b.max_pairs > MINE_MAX_PAIRS_LIMIT
    ) {
      return {
        ok: false,
        error: `max_pairs must be an integer between 1 and ${MINE_MAX_PAIRS_LIMIT}`,
      }
    }
    maxPairs = b.max_pairs
  }

  return {
    ok: true,
    since,
    maxPairs,
    batchSize: Math.min(MINE_BATCH_SIZE, maxPairs),
  }
}

// ---------------------------------------------------------------------------
// Lexical dedupe against pending candidates
// ---------------------------------------------------------------------------

/**
 * The pending queue stores no embedding, so the embedding dedupe in
 * mine-batch only covers approved KB entries and the current run.
 * Across runs the same fact could be re-queued while still pending.
 * This token-set Jaccard check is the cheap stopgap: no LLM, no
 * embedding call, one bounded query per mine-batch call. Embedding
 * dedupe against pending rows is the documented next step (it needs
 * an embedding column on ai_learning_queue).
 */
export const LEXICAL_DUPLICATE_THRESHOLD = 0.8

const STOPWORDS = new Set([
  // pt-BR
  'a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na',
  'nos', 'nas', 'um', 'uma', 'uns', 'umas', 'para', 'pra', 'por',
  'pelo', 'pela', 'com', 'sem', 'que', 'se', 'ao', 'aos', 'à', 'às',
  'é', 'são', 'ser', 'como', 'mais', 'muito', 'já', 'também', 'ou',
  'mas', 'quando', 'onde', 'qual', 'quais', 'seu', 'sua', 'meu',
  'minha', 'você', 'voce', 'isso', 'esse', 'essa', 'este', 'esta',
  // en
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for',
  'with', 'without', 'is', 'are', 'be', 'we', 'you', 'our', 'your',
  'it', 'this', 'that', 'at', 'by', 'from', 'as', 'if', 'when',
])

/** Normalized token set: lowercase, accents stripped, stopwords out. */
export function tokenizeForDedupe(text: string): Set<string> {
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  const tokens = new Set<string>()
  for (const tok of normalized.split(/[^a-z0-9]+/)) {
    if (tok.length < 2) continue
    if (STOPWORDS.has(tok)) continue
    tokens.add(tok)
  }
  return tokens
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const tok of a) if (b.has(tok)) intersection++
  return intersection / (a.size + b.size - intersection)
}

export interface PendingCandidateText {
  suggested_title: string
  suggested_content: string
}

/**
 * True when title+content is a near-duplicate (Jaccard >= threshold)
 * of any pending candidate. Callers pass a bounded list (the route
 * fetches at most 200 pending rows once per call, plus whatever it
 * queued earlier in the same call).
 */
export function isLexicalDuplicate(
  title: string,
  content: string,
  pending: PendingCandidateText[],
  threshold: number = LEXICAL_DUPLICATE_THRESHOLD,
): boolean {
  const mine = tokenizeForDedupe(`${title} ${content}`)
  if (mine.size === 0) return false
  return pending.some(
    (p) =>
      jaccardSimilarity(
        mine,
        tokenizeForDedupe(`${p.suggested_title} ${p.suggested_content}`),
      ) >= threshold,
  )
}
