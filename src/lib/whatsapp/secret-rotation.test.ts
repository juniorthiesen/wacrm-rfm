import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  decrypt,
  decryptStoredSecret,
  encrypt,
  encryptStoredSecret,
  isLegacyFormat,
  isStoredSecretCurrent,
} from './encryption'
import {
  parseRotationArgs,
  rotateTable,
  type EncryptedTable,
} from './secret-rotation'

const KEY2 = '11'.repeat(32)
const TABLE: EncryptedTable = {
  table: 'whatsapp_config',
  columns: ['access_token', 'verify_token'],
}

type Row = Record<string, unknown>

/** Minimal in-memory Supabase stand-in for the rotation walk. */
function fakeDb(rows: Row[]) {
  const state = { rows: rows.map((r) => ({ ...r })), updates: 0 }
  const db = {
    from() {
      let mode: 'select' | 'update' = 'select'
      let patch: Record<string, unknown> = {}
      const filters: Array<[string, unknown]> = []
      let limit = Number.POSITIVE_INFINITY
      const query = {
        select() {
          return query
        },
        update(p: Record<string, unknown>) {
          mode = 'update'
          patch = p
          return query
        },
        order() {
          return query
        },
        limit(n: number) {
          limit = n
          return query
        },
        gt(column: string, value: string) {
          filters.push([`gt:${column}`, value])
          return query
        },
        eq(column: string, value: unknown) {
          filters.push([column, value])
          return query
        },
        then(resolve: (v: unknown) => void) {
          const matches = (row: Row) =>
            filters.every(([column, value]) =>
              column.startsWith('gt:')
                ? String(row[column.slice(3)]) > String(value)
                : // JSONB compare-and-swap is by value in PostgREST.
                  JSON.stringify(row[column]) === JSON.stringify(value),
            )
          if (mode === 'select') {
            resolve({
              data: state.rows.filter(matches).slice(0, limit),
              error: null,
            })
          } else {
            const hit = state.rows.filter(matches)
            for (const row of hit) Object.assign(row, patch)
            state.updates += hit.length
            resolve({ data: hit.map((r) => ({ id: r.id })), error: null })
          }
        },
      }
      return query
    },
  }
  return { db: db as unknown as SupabaseClient, state }
}

function withKey2<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.ENCRYPTION_KEYS
  process.env.ENCRYPTION_KEYS = `2:${KEY2}`
  return fn().finally(() => {
    if (previous === undefined) delete process.env.ENCRYPTION_KEYS
    else process.env.ENCRYPTION_KEYS = previous
  })
}

const deps = (db: SupabaseClient, dryRun: boolean) => ({
  db,
  isStale: isLegacyFormat,
  reencrypt: (value: string) => encrypt(decrypt(value)),
  options: { dryRun, batchSize: 200 },
})

describe('parseRotationArgs', () => {
  it('dry-runs by default; --apply opts in to writing', () => {
    expect(parseRotationArgs([])).toEqual({
      ok: true,
      options: { dryRun: true, batchSize: 200 },
    })
    expect(parseRotationArgs(['--apply'])).toEqual({
      ok: true,
      options: { dryRun: false, batchSize: 200 },
    })
    expect(parseRotationArgs(['--nope']).ok).toBe(false)
    expect(parseRotationArgs(['--batch-size=0']).ok).toBe(false)
  })
})

describe('rotateTable with synthetic secrets', () => {
  it('dry-run counts without writing', async () => {
    const v1 = encrypt('token-a')
    const { db, state } = fakeDb([
      { id: '1', user_id: 'u1', access_token: v1, verify_token: null },
    ])
    await withKey2(async () => {
      const result = await rotateTable(TABLE, deps(db, true))
      expect(result.counts).toEqual({
        scanned: 1,
        current: 0,
        rotated: 1,
        failed: 0,
        conflicts: 0,
      })
    })
    expect(state.rows[0].access_token).toBe(v1)
    expect(state.updates).toBe(0)
  })

  it('apply rotates v1 to v2 and is idempotent', async () => {
    const { db, state } = fakeDb([
      {
        id: '1',
        user_id: 'u1',
        access_token: encrypt('token-a'),
        verify_token: encrypt('verify-a'),
      },
    ])
    await withKey2(async () => {
      const first = await rotateTable(TABLE, deps(db, false))
      expect(first.counts.rotated).toBe(2)
      expect(String(state.rows[0].access_token).startsWith('v2:')).toBe(true)
      expect(decrypt(String(state.rows[0].access_token))).toBe('token-a')

      const second = await rotateTable(TABLE, deps(db, false))
      expect(second.counts).toEqual({
        scanned: 2,
        current: 2,
        rotated: 0,
        failed: 0,
        conflicts: 0,
      })
    })
  })

  it('wrong key fails the value and leaves the row untouched', async () => {
    // Ciphertext under key 2, but the walk runs with a different key 2.
    let foreign = ''
    await withKey2(async () => {
      foreign = encrypt('token-foreign')
    })
    const { db, state } = fakeDb([
      { id: '1', user_id: 'u1', access_token: foreign, verify_token: null },
    ])
    const previous = process.env.ENCRYPTION_KEYS
    process.env.ENCRYPTION_KEYS = `3:${'22'.repeat(32)},2:${'33'.repeat(32)}`
    try {
      const result = await rotateTable(TABLE, deps(db, false))
      expect(result.counts.failed).toBe(1)
      expect(result.counts.rotated).toBe(0)
      expect(result.failures).toEqual([
        { table: 'whatsapp_config', id: '1', column: 'access_token' },
      ])
    } finally {
      if (previous === undefined) delete process.env.ENCRYPTION_KEYS
      else process.env.ENCRYPTION_KEYS = previous
    }
    expect(state.rows[0].access_token).toBe(foreign)
    expect(state.updates).toBe(0)
  })
})

describe('rotateTable storedSecret + JSONB (Meta Ads / Woo)', () => {
  const WOO: EncryptedTable = {
    table: 'integration_configs',
    columns: ['webhook_secret'],
    storedSecret: true,
    jsonColumns: [
      { column: 'credentials', keys: ['consumer_key', 'consumer_secret'] },
    ],
  }
  const storedDeps = (db: SupabaseClient, dryRun: boolean) => ({
    db,
    isStale: (value: string, table: EncryptedTable) =>
      table.storedSecret ? !isStoredSecretCurrent(value) : isLegacyFormat(value),
    reencrypt: (value: string) =>
      encryptStoredSecret(decryptStoredSecret(value)),
    options: { dryRun, batchSize: 200 },
  })

  it('dry-run counts legacy plaintext without writing', async () => {
    const { db, state } = fakeDb([
      {
        id: '1',
        user_id: 'u1',
        webhook_secret: 'plain-wh',
        credentials: { consumer_key: 'ck_plain', consumer_secret: 'cs_plain', other: 'keep' },
      },
    ])
    const result = await rotateTable(WOO, storedDeps(db, true))
    expect(result.counts).toEqual({
      scanned: 3, current: 0, rotated: 3, failed: 0, conflicts: 0,
    })
    expect(state.updates).toBe(0)
    expect(state.rows[0].webhook_secret).toBe('plain-wh')
  })

  it('apply encrypts plaintext + JSONB fields, preserves other keys, idempotent', async () => {
    const { db, state } = fakeDb([
      {
        id: '1',
        user_id: 'u1',
        webhook_secret: 'plain-wh',
        credentials: { consumer_key: 'ck_plain', consumer_secret: 'cs_plain', other: 'keep' },
      },
    ])
    const first = await rotateTable(WOO, storedDeps(db, false))
    expect(first.counts.rotated).toBe(3)
    const row = state.rows[0]
    expect(String(row.webhook_secret).startsWith('enc1:')).toBe(true)
    expect(decryptStoredSecret(String(row.webhook_secret))).toBe('plain-wh')
    const creds = row.credentials as Record<string, string>
    expect(creds.consumer_key.startsWith('enc1:')).toBe(true)
    expect(decryptStoredSecret(creds.consumer_secret)).toBe('cs_plain')
    expect(creds.other).toBe('keep')

    const second = await rotateTable(WOO, storedDeps(db, false))
    expect(second.counts).toEqual({
      scanned: 3, current: 3, rotated: 0, failed: 0, conflicts: 0,
    })
  })
})
