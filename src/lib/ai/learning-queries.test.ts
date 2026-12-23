import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createLearningCandidate } from './learning-queries'

/** Minimal Supabase stub capturing the inserted row. */
function stubDb() {
  const inserted: Record<string, unknown>[] = []
  const db = {
    auth: {
      getUser: async () => ({ data: { user: { id: 'user-1' } } }),
    },
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row)
        return {
          select: () => ({
            single: async () => ({ data: { id: 'row-1', ...row }, error: null }),
          }),
        }
      },
    }),
  }
  return { db: db as unknown as SupabaseClient, inserted }
}

describe('createLearningCandidate anonymization', () => {
  it('masks excerpt/title/content and forces contact_id null', async () => {
    const { db, inserted } = stubDb()
    await createLearningCandidate(db, {
      agent_id: 'agent-1',
      // Even a caller smuggling contact_id in (untyped) cannot get
      // it persisted.
      ...({ contact_id: 'contact-9' } as Record<string, unknown>),
      source_excerpt:
        'Q: Oi, sou a Maria Silva, (41) 99999-8888\nA: Maria, o frete é R$ 19,90',
      suggested_title: 'Frete para Maria Silva',
      suggested_content: 'Frete fixo de R$ 19,90; CPF 123.456.789-09 na nota.',
      names: ['Maria Silva'],
    })
    expect(inserted).toHaveLength(1)
    const row = inserted[0]
    expect(row.contact_id).toBeNull()
    expect(row.source_excerpt).toBe(
      'Q: Oi, sou a [nome], [telefone]\nA: [nome], o frete é R$ 19,90',
    )
    expect(row.suggested_title).toBe('Frete para [nome]')
    expect(row.suggested_content).toBe(
      'Frete fixo de R$ 19,90; CPF [cpf] na nota.',
    )
    expect(row.status).toBe('pending')
  })

  it('keeps a null excerpt null', async () => {
    const { db, inserted } = stubDb()
    await createLearningCandidate(db, {
      agent_id: null,
      source_excerpt: null,
      suggested_title: 'Horário',
      suggested_content: '9h às 18h',
    })
    expect(inserted[0].source_excerpt).toBeNull()
    expect(inserted[0].contact_id).toBeNull()
  })
})
