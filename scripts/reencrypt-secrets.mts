import { createClient } from '@supabase/supabase-js'
import {
  decrypt,
  decryptStoredSecret,
  encrypt,
  encryptStoredSecret,
  isLegacyFormat,
  isStoredSecretCurrent,
} from '../src/lib/whatsapp/encryption.ts'
import {
  formatRotationSummary,
  parseRotationArgs,
  rotateAllTables,
} from '../src/lib/whatsapp/secret-rotation.ts'

/**
 * Re-encrypt stored secrets onto the current key.
 * Dry-run by default; pass --apply to write. See
 * docs/encryption-key-rotation.md for the full runbook.
 * Never prints secrets or ciphertext.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} must be set`)
  return value
}

async function main(): Promise<number> {
  const parsed = parseRotationArgs(process.argv.slice(2))
  if (!parsed.ok) {
    console.error(parsed.error)
    console.error(
      'Usage: npm run secrets:reencrypt -- [--apply] [--batch-size=200]',
    )
    return 2
  }

  const db = createClient(
    requiredEnv('NEXT_PUBLIC_SUPABASE_URL'),
    requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { persistSession: false, autoRefreshToken: false } },
  )

  const results = await rotateAllTables({
    db,
    // storedSecret tables (Meta Ads, Woo) may still hold legacy
    // plaintext: stale unless `enc1:`-wrapped on the current key,
    // so --apply also migrates plaintext to ciphertext.
    isStale: (value, table) =>
      table.storedSecret ? !isStoredSecretCurrent(value) : isLegacyFormat(value),
    reencrypt: (value, table) =>
      table.storedSecret
        ? encryptStoredSecret(decryptStoredSecret(value))
        : encrypt(decrypt(value)),
    options: parsed.options,
  })

  console.log(
    parsed.options.dryRun
      ? 'Dry run: nothing was written. Re-run with --apply to rotate.'
      : 'Re-encryption finished.',
  )
  for (const line of formatRotationSummary(results, parsed.options.dryRun)) {
    console.log(line)
  }
  return results.some((result) => result.counts.failed > 0) ? 1 : 0
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (err: unknown) => {
    console.error(
      err instanceof Error
        ? `${err.name}: ${err.message}`
        : 'Re-encryption failed',
    )
    process.exitCode = 1
  },
)
