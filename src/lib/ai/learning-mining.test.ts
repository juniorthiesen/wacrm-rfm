import { describe, expect, it } from 'vitest'
import {
  isLexicalDuplicate,
  jaccardSimilarity,
  MineBatchTracker,
  parseMineBatchParams,
  tokenizeForDedupe,
} from './learning-mining'

const NOW = new Date('2026-12-22T12:00:00.000Z')

describe('parseMineBatchParams', () => {
  it('defaults: no body = start of history, cap 500, batch 10', () => {
    expect(parseMineBatchParams(undefined, NOW)).toEqual({
      ok: true,
      since: null,
      maxPairs: 500,
      batchSize: 10,
    })
    expect(parseMineBatchParams({}, NOW)).toMatchObject({ ok: true })
    expect(parseMineBatchParams({ since: null }, NOW)).toMatchObject({
      ok: true,
      since: null,
    })
  })

  it('accepts a past ISO since and normalizes it', () => {
    expect(
      parseMineBatchParams({ since: '2026-09-23T00:00:00.000Z' }, NOW),
    ).toMatchObject({ ok: true, since: '2026-09-23T00:00:00.000Z' })
  })

  it('rejects invalid since', () => {
    for (const since of ['ontem', '2026-13-40T00:00:00Z', 123, true]) {
      expect(parseMineBatchParams({ since }, NOW).ok).toBe(false)
    }
  })

  it('rejects future since', () => {
    expect(
      parseMineBatchParams({ since: '2026-12-23T00:00:00.000Z' }, NOW).ok,
    ).toBe(false)
  })

  it('batch is min(10, max_pairs) so the cap is never overshot', () => {
    expect(parseMineBatchParams({ max_pairs: 500 }, NOW)).toMatchObject({
      ok: true,
      maxPairs: 500,
      batchSize: 10,
    })
    expect(parseMineBatchParams({ max_pairs: 30 }, NOW)).toMatchObject({
      ok: true,
      maxPairs: 30,
      batchSize: 10,
    })
    expect(parseMineBatchParams({ max_pairs: 4 }, NOW)).toMatchObject({
      ok: true,
      maxPairs: 4,
      batchSize: 4,
    })
    expect(parseMineBatchParams({ max_pairs: 1 }, NOW)).toMatchObject({
      ok: true,
      batchSize: 1,
    })
    expect(parseMineBatchParams({ max_pairs: 5000 }, NOW)).toMatchObject({
      ok: true,
      batchSize: 10,
    })
  })

  it('rejects max_pairs outside integer 1..5000', () => {
    for (const max_pairs of [0, -1, 5001, 10.5, '500', null, true]) {
      expect(parseMineBatchParams({ max_pairs }, NOW).ok).toBe(false)
    }
  })

  it('rejects a non-object body', () => {
    expect(parseMineBatchParams('since=ontem', NOW).ok).toBe(false)
    expect(parseMineBatchParams([1, 2], NOW).ok).toBe(false)
  })
})

describe('lexical dedupe', () => {
  it('tokenizes ignoring accents, case and stopwords', () => {
    expect(tokenizeForDedupe('Horário de funcionamento da loja')).toEqual(
      new Set(['horario', 'funcionamento', 'loja']),
    )
  })

  it('jaccard of identical sets is 1, disjoint is 0', () => {
    const a = new Set(['frete', 'prazo'])
    expect(jaccardSimilarity(a, new Set(['prazo', 'frete']))).toBe(1)
    expect(jaccardSimilarity(a, new Set(['troca']))).toBe(0)
    expect(jaccardSimilarity(a, new Set())).toBe(0)
  })

  const pending = [
    {
      suggested_title: 'Horário de funcionamento',
      suggested_content:
        'A loja funciona de segunda a sexta, das 9h às 18h, e sábado das 9h às 13h.',
    },
    {
      suggested_title: 'Prazo de entrega',
      suggested_content: 'Entregas em Curitiba levam de 1 a 3 dias úteis.',
    },
  ]

  it('flags a reworded duplicate of a pending candidate', () => {
    expect(
      isLexicalDuplicate(
        'Horario de funcionamento da loja',
        'Funcionamos de segunda a sexta das 9h às 18h e no sábado das 9h às 13h.',
        pending,
      ),
    ).toBe(true)
  })

  it('does not flag a different fact', () => {
    expect(
      isLexicalDuplicate(
        'Formas de pagamento',
        'Aceitamos Pix, cartão de crédito em até 12x e boleto.',
        pending,
      ),
    ).toBe(false)
  })

  it('does not flag against an empty pending list', () => {
    expect(isLexicalDuplicate('Horário', '9h às 18h', [])).toBe(false)
  })

  it('same topic but materially different content is not a duplicate', () => {
    expect(
      isLexicalDuplicate(
        'Prazo de entrega',
        'Para outros estados o prazo é de 7 a 15 dias úteis via transportadora, com rastreio por e-mail.',
        pending,
      ),
    ).toBe(false)
  })
})

describe('MineBatchTracker', () => {
  const T = (n: number) => `2026-12-0${n}T00:00:00.000Z`

  it('counts outcomes and advances the cursor to the last pair', () => {
    const tr = new MineBatchTracker(T(1))
    tr.recordOutcome('queued', T(2))
    tr.recordOutcome('no_fact', T(3))
    tr.recordOutcome('duplicate', T(4))
    expect(tr.summary(10, 10, 500)).toEqual({
      processed: 3,
      queued: 1,
      skipped_no_fact: 1,
      skipped_duplicate: 1,
      errors: 0,
      first_error: null,
      stopped_on_error: false,
      next_since: T(4),
      cap_reached: false,
    })
  })

  it('exhausted period returns next_since null', () => {
    const tr = new MineBatchTracker(T(1))
    tr.recordOutcome('queued', T(2))
    expect(tr.summary(1, 10, 500).next_since).toBeNull()
  })

  it('error stops the batch and keeps the cursor before the failed pair', () => {
    const tr = new MineBatchTracker(T(1))
    tr.recordOutcome('queued', T(2))
    tr.recordError('extraction: timed out')
    const sum = tr.summary(10, 10, 500)
    expect(sum).toMatchObject({
      processed: 2,
      queued: 1,
      errors: 1,
      first_error: 'extraction: timed out',
      stopped_on_error: true,
      // Resume point is the last COMPLETED pair, not the failed one.
      next_since: T(2),
      cap_reached: false,
    })
  })

  it('error on the first pair resumes from the incoming cursor', () => {
    const tr = new MineBatchTracker(T(1))
    tr.recordError('embedding: HTTP 500')
    expect(tr.summary(10, 10, 500)).toMatchObject({
      processed: 1,
      errors: 1,
      stopped_on_error: true,
      next_since: T(1),
    })
  })

  it('cap_reached only when the cap is consumed with history left', () => {
    const tr = new MineBatchTracker(T(1))
    for (let i = 0; i < 10; i++) tr.recordOutcome('no_fact', T(2))
    expect(tr.summary(10, 10, 10).cap_reached).toBe(true)
    expect(tr.summary(10, 10, 500).cap_reached).toBe(false)
  })
})
