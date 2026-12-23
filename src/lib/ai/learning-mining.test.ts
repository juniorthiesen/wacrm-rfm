import { describe, expect, it } from 'vitest'
import {
  isLexicalDuplicate,
  jaccardSimilarity,
  parseMineBatchParams,
  tokenizeForDedupe,
} from './learning-mining'

const NOW = new Date('2026-12-22T12:00:00.000Z')

describe('parseMineBatchParams', () => {
  it('defaults: no body = start of history, cap 500, batch 50', () => {
    expect(parseMineBatchParams(undefined, NOW)).toEqual({
      ok: true,
      since: null,
      maxPairs: 500,
      batchSize: 50,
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

  it('batch is min(50, max_pairs) so the cap is never overshot', () => {
    expect(parseMineBatchParams({ max_pairs: 500 }, NOW)).toMatchObject({
      ok: true,
      maxPairs: 500,
      batchSize: 50,
    })
    expect(parseMineBatchParams({ max_pairs: 30 }, NOW)).toMatchObject({
      ok: true,
      maxPairs: 30,
      batchSize: 30,
    })
    expect(parseMineBatchParams({ max_pairs: 1 }, NOW)).toMatchObject({
      ok: true,
      batchSize: 1,
    })
    expect(parseMineBatchParams({ max_pairs: 5000 }, NOW)).toMatchObject({
      ok: true,
      batchSize: 50,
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
