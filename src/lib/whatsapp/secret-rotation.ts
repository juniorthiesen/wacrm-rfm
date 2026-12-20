import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Re-encryption walk for key rotation (T1 bloco 2, adapted from
 * upstream f45d71c to this fork's tables and per-user tenancy).
 *
 * Safety properties:
 *  - dry-run is the DEFAULT; writing requires explicit `--apply`;
 *  - a value that fails to decrypt is counted and reported by
 *    table/row/column, never written, and never printed;
 *  - writes are compare-and-swap on the old ciphertext, so a value
 *    changed mid-run is a conflict (kept), not an overwrite;
 *  - re-running is idempotent: current values are skipped.
 */

export const ENCRYPTED_COLUMNS = [
  { table: 'whatsapp_config', columns: ['access_token', 'verify_token'] },
  { table: 'ai_provider_keys', columns: ['encrypted_key'] },
  {
    table: 'email_config',
    columns: ['api_key_encrypted', 'webhook_secret_encrypted'],
  },
  // T1b: historically plaintext, now `enc1:`-wrapped (storedSecret).
  // The walk also migrates legacy plaintext rows to ciphertext.
  { table: 'meta_ads_config', columns: ['access_token'], storedSecret: true },
  {
    table: 'integration_configs',
    columns: ['webhook_secret'],
    storedSecret: true,
    jsonColumns: [
      {
        column: 'credentials',
        keys: [
          'consumer_key',
          'consumer_secret',
          'access_token',
          'api_key',
          'api_secret',
          'secret',
          'token',
        ],
      },
    ],
  },
] as const

export type JsonSecretColumn = {
  column: string
  keys: readonly string[]
}

export type EncryptedTable = {
  table: string
  columns: readonly string[]
  /** Values use the `enc1:` wrapper; legacy plaintext is migrated. */
  storedSecret?: boolean
  /** Secret string fields nested inside a JSONB column. */
  jsonColumns?: readonly JsonSecretColumn[]
}

export const DEFAULT_BATCH_SIZE = 200
export const MAX_BATCH_SIZE = 1000

export type RotationOptions = {
  dryRun: boolean
  batchSize: number
}

export type ParsedRotationArgs =
  | { ok: true; options: RotationOptions }
  | { ok: false; error: string }

export type RotationCounts = {
  scanned: number
  current: number
  rotated: number
  failed: number
  conflicts: number
}

export type RotationFailure = {
  table: string
  id: string
  column: string
}

export type TableRotationResult = {
  table: string
  counts: RotationCounts
  failures: RotationFailure[]
}

export type EncryptedRow = {
  id: string
  userId: string
  /** Keyed by column, or `column.key` for JSONB-nested secrets. */
  values: ReadonlyMap<string, string>
  /** Original JSONB objects, for merge + compare-and-swap. */
  jsonOriginals: ReadonlyMap<string, Record<string, unknown>>
}

export type ColumnPlan = {
  current: string[]
  stale: string[]
}

export type RotationDeps = {
  db: SupabaseClient
  isStale: (value: string, table: EncryptedTable) => boolean
  reencrypt: (value: string, table: EncryptedTable) => string
  options: RotationOptions
}

export class RotationQueryError extends Error {
  constructor(table: string, operation: string, reason: string) {
    super(`${operation} on ${table} failed: ${reason}`)
    this.name = 'RotationQueryError'
  }
}

export function parseRotationArgs(
  argv: readonly string[],
): ParsedRotationArgs {
  // Dry-run by default: an operator who forgets the flag must not
  // write. `--apply` is the explicit opt-in to mutate.
  const options: RotationOptions = {
    dryRun: true,
    batchSize: DEFAULT_BATCH_SIZE,
  }
  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (arg === '--apply') {
      options.dryRun = false
      continue
    }
    if (arg.startsWith('--batch-size=')) {
      const value = arg.slice('--batch-size='.length)
      const size = /^\d+$/.test(value) ? Number(value) : NaN
      if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH_SIZE) {
        return {
          ok: false,
          error: `--batch-size must be an integer from 1 to ${MAX_BATCH_SIZE}`,
        }
      }
      options.batchSize = size
      continue
    }
    return { ok: false, error: `Unknown argument: ${arg}` }
  }
  return { ok: true, options }
}

export function emptyCounts(): RotationCounts {
  return { scanned: 0, current: 0, rotated: 0, failed: 0, conflicts: 0 }
}

export function toEncryptedRow(
  raw: unknown,
  table: EncryptedTable,
): EncryptedRow | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = new Map<string, unknown>(Object.entries(raw))
  const id = record.get('id')
  const userId = record.get('user_id')
  if (typeof id !== 'string' || typeof userId !== 'string') return null
  const values = new Map<string, string>()
  for (const column of table.columns) {
    const value = record.get(column)
    if (typeof value === 'string' && value !== '') values.set(column, value)
  }
  const jsonOriginals = new Map<string, Record<string, unknown>>()
  for (const json of table.jsonColumns ?? []) {
    const obj = record.get(json.column)
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) continue
    const entries = Object.entries(obj)
    jsonOriginals.set(json.column, Object.fromEntries(entries))
    for (const key of json.keys) {
      const value = entries.find(([k]) => k === key)?.[1]
      if (typeof value === 'string' && value !== '') {
        values.set(`${json.column}.${key}`, value)
      }
    }
  }
  return { id, userId, values, jsonOriginals }
}

export function planRowRotation(
  row: EncryptedRow,
  table: EncryptedTable,
  isStale: (value: string, table: EncryptedTable) => boolean,
): ColumnPlan {
  const plan: ColumnPlan = { current: [], stale: [] }
  for (const [column, value] of row.values) {
    if (isStale(value, table)) plan.stale.push(column)
    else plan.current.push(column)
  }
  return plan
}

export function selectColumns(table: EncryptedTable): string {
  const json = (table.jsonColumns ?? []).map((j) => j.column)
  return ['id', 'user_id', ...table.columns, ...json].join(', ')
}

export function formatRotationSummary(
  results: readonly TableRotationResult[],
  dryRun: boolean,
): string[] {
  const rotatedLabel = dryRun ? 'would rotate' : 'rotated'
  const lines = results.map(
    ({ table, counts }) =>
      `${table}: scanned ${counts.scanned}, current ${counts.current}, ${rotatedLabel} ${counts.rotated}, failed ${counts.failed}, conflicts ${counts.conflicts}`,
  )
  for (const result of results) {
    for (const failure of result.failures) {
      lines.push(
        `failed: ${failure.table} row ${failure.id} column ${failure.column}`,
      )
    }
  }
  return lines
}

async function fetchBatch(
  table: EncryptedTable,
  deps: RotationDeps,
  afterId: string | null,
): Promise<unknown[]> {
  const base = deps.db
    .from(table.table)
    .select(selectColumns(table))
    .order('id', { ascending: true })
    .limit(deps.options.batchSize)
  const { data, error } = await (afterId === null
    ? base
    : base.gt('id', afterId))
  if (error) {
    throw new RotationQueryError(
      table.table,
      'select',
      error.code || 'no error code',
    )
  }
  const rows: unknown[] = data ?? []
  return rows
}

async function writeRow(
  table: EncryptedTable,
  deps: RotationDeps,
  row: EncryptedRow,
  patch: Record<string, unknown>,
): Promise<boolean> {
  let query = deps.db
    .from(table.table)
    .update(patch)
    .eq('id', row.id)
    .eq('user_id', row.userId)
  // Compare-and-swap: only write if every column still holds the
  // ciphertext we decrypted. A concurrent save wins; we report a
  // conflict instead of clobbering it.
  for (const column of Object.keys(patch)) {
    const jsonOriginal = row.jsonOriginals.get(column)
    query = query.eq(
      column,
      (jsonOriginal ?? row.values.get(column) ?? '') as never,
    )
  }
  const { data, error } = await query.select('id')
  if (error) {
    throw new RotationQueryError(
      table.table,
      'update',
      error.code || 'no error code',
    )
  }
  return (data ?? []).length > 0
}

async function rotateRow(
  table: EncryptedTable,
  deps: RotationDeps,
  row: EncryptedRow,
  result: TableRotationResult,
): Promise<void> {
  const plan = planRowRotation(row, table, deps.isStale)
  result.counts.scanned += row.values.size
  result.counts.current += plan.current.length
  const patch: Record<string, unknown> = {}
  let rotatable = 0
  for (const column of plan.stale) {
    try {
      const next = deps.reencrypt(row.values.get(column) ?? '', table)
      const dot = column.indexOf('.')
      const jsonColumn =
        dot > 0 &&
        (table.jsonColumns ?? []).some((j) => j.column === column.slice(0, dot))
          ? column.slice(0, dot)
          : null
      if (jsonColumn) {
        const merged = {
          ...(patch[jsonColumn] as Record<string, unknown> | undefined) ??
            row.jsonOriginals.get(jsonColumn) ??
            {},
          [column.slice(dot + 1)]: next,
        }
        patch[jsonColumn] = merged
      } else {
        patch[column] = next
      }
      rotatable += 1
    } catch {
      // Wrong/missing key or corrupt value: count it, never write.
      result.counts.failed += 1
      result.failures.push({ table: table.table, id: row.id, column })
    }
  }
  if (rotatable === 0) return
  if (deps.options.dryRun || (await writeRow(table, deps, row, patch))) {
    result.counts.rotated += rotatable
  } else {
    result.counts.conflicts += rotatable
  }
}

export async function rotateTable(
  table: EncryptedTable,
  deps: RotationDeps,
): Promise<TableRotationResult> {
  const result: TableRotationResult = {
    table: table.table,
    counts: emptyCounts(),
    failures: [],
  }
  let afterId: string | null = null
  for (;;) {
    const batch = await fetchBatch(table, deps, afterId)
    for (const raw of batch) {
      const row = toEncryptedRow(raw, table)
      if (!row) {
        throw new RotationQueryError(
          table.table,
          'select',
          'row without id or user_id',
        )
      }
      await rotateRow(table, deps, row, result)
      afterId = row.id
    }
    if (batch.length < deps.options.batchSize) return result
  }
}

export async function rotateAllTables(
  deps: RotationDeps,
): Promise<TableRotationResult[]> {
  const results: TableRotationResult[] = []
  for (const table of ENCRYPTED_COLUMNS) {
    results.push(await rotateTable(table, deps))
  }
  return results
}
