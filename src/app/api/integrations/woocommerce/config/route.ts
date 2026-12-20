import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import crypto from "crypto"
import {
  credentialPresence,
  decryptCredentials,
  decryptWebhookSecret,
  encryptCredentials,
  encryptWebhookSecret,
} from "@/lib/commerce/credentials"

/**
 * CRUD for the user's WooCommerce integration row in `integration_configs`.
 *
 *   GET  /api/integrations/woocommerce/config
 *     Masked config: presence flags only, never a secret. The webhook
 *     secret is revealed solely via POST .../config/reveal (explicit
 *     operator action, rate-limited) because it must be pasted into WP.
 *
 *   PUT  /api/integrations/woocommerce/config
 *     Upserts the row. Body: { store_url, consumer_key?,
 *     consumer_secret?, webhook_secret?, regenerate_secret?, status }.
 *     Omitted/empty secret fields keep the stored value.
 *
 *   DELETE /api/integrations/woocommerce/config
 *
 * Secrets at rest (T1b): credentials JSONB fields and webhook_secret
 * are written `enc1:`-wrapped ciphertext (versioned keyring); legacy
 * plaintext rows still read, and any save re-encrypts them.
 */

interface ConfigPutBody {
  store_url?: string
  consumer_key?: string
  consumer_secret?: string
  webhook_secret?: string
  regenerate_secret?: boolean
  status?: "active" | "inactive"
}

type ConfigRow = {
  id: string
  store_url: string
  status: string
  credentials: unknown
  webhook_secret: string | null
  updated_at?: string
}

function publicConfig(row: ConfigRow | null) {
  if (!row) return null
  return {
    id: row.id,
    store_url: row.store_url,
    status: row.status,
    ...credentialPresence(row.credentials),
    has_webhook_secret: !!row.webhook_secret,
    updated_at: row.updated_at ?? null,
  }
}

async function requireUser() {
  const supabase = await createClient()
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()
  return { supabase, user: error ? null : user }
}

export async function GET() {
  const { supabase, user } = await requireUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const { data, error } = await supabase
    .from("integration_configs")
    .select("id, store_url, status, credentials, webhook_secret, updated_at")
    .eq("user_id", user.id)
    .eq("platform", "woocommerce")
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ config: publicConfig(data as ConfigRow | null) })
}

export async function PUT(request: Request) {
  const { supabase, user } = await requireUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  let body: ConfigPutBody
  try {
    body = (await request.json()) as ConfigPutBody
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  if (!body.store_url) {
    return NextResponse.json({ error: "store_url is required" }, { status: 400 })
  }
  const storeUrl = body.store_url.replace(/\/+$/, "")

  const { data: existing } = await supabase
    .from("integration_configs")
    .select("id, store_url, status, credentials, webhook_secret, updated_at")
    .eq("user_id", user.id)
    .eq("platform", "woocommerce")
    .maybeSingle()

  const existingCreds = decryptCredentials(existing?.credentials)
  const credentials = encryptCredentials({
    consumer_key: body.consumer_key?.trim() || existingCreds.consumer_key,
    consumer_secret:
      body.consumer_secret?.trim() || existingCreds.consumer_secret,
  })

  const webhookSecretPlain = body.regenerate_secret
    ? crypto.randomBytes(32).toString("hex")
    : body.webhook_secret?.trim() ||
      decryptWebhookSecret(existing?.webhook_secret ?? null)

  const status = body.status ?? existing?.status ?? "inactive"

  if (status === "active" && !webhookSecretPlain) {
    return NextResponse.json(
      {
        error:
          "Cannot activate WooCommerce integration without a webhook secret. Use regenerate_secret=true or provide webhook_secret.",
      },
      { status: 400 },
    )
  }

  const row = {
    user_id: user.id,
    platform: "woocommerce" as const,
    status,
    store_url: storeUrl,
    credentials,
    webhook_secret: webhookSecretPlain
      ? encryptWebhookSecret(webhookSecretPlain)
      : null,
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase
    .from("integration_configs")
    .upsert(row, { onConflict: "user_id,platform" })
    .select("id, store_url, status, credentials, webhook_secret, updated_at")
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ config: publicConfig(data as ConfigRow) })
}

export async function DELETE() {
  const { supabase, user } = await requireUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const { error } = await supabase
    .from("integration_configs")
    .delete()
    .eq("user_id", user.id)
    .eq("platform", "woocommerce")

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true })
}
