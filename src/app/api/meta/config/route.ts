import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import {
  decryptStoredSecret,
  encryptStoredSecret,
} from "@/lib/whatsapp/encryption"

/**
 * Meta Ads config (T1b): the access token is encrypted at rest
 * (`enc1:`-wrapped, versioned keyring; legacy plaintext still reads)
 * and never returned to the browser.
 *   GET → { config: { configured, ad_account_id, last_synced_at } | null }
 *   PUT { ad_account_id, access_token? } — omitted/empty token keeps
 *       the stored one (and re-encrypts legacy plaintext on save).
 */

async function requireUser() {
  const db = await createClient()
  const {
    data: { user },
    error,
  } = await db.auth.getUser()
  return { db, user: error ? null : user }
}

export async function GET() {
  const { db, user } = await requireUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const { data, error } = await db
    .from("meta_ads_config")
    .select("access_token, ad_account_id, last_synced_at")
    .eq("user_id", user.id)
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({
    config: data
      ? {
          configured: !!data.access_token,
          ad_account_id: data.ad_account_id,
          last_synced_at: data.last_synced_at,
        }
      : null,
  })
}

export async function PUT(request: Request) {
  const { db, user } = await requireUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  let body: { access_token?: string; ad_account_id?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const adAccountId = body.ad_account_id?.trim()
  if (!adAccountId) {
    return NextResponse.json({ error: "ad_account_id is required" }, { status: 400 })
  }
  const { data: existing } = await db
    .from("meta_ads_config")
    .select("access_token")
    .eq("user_id", user.id)
    .maybeSingle()
  const tokenPlain =
    body.access_token?.trim() ||
    (existing?.access_token
      ? decryptStoredSecret(existing.access_token)
      : null)
  if (!tokenPlain) {
    return NextResponse.json({ error: "access_token is required" }, { status: 400 })
  }
  const { error } = await db.from("meta_ads_config").upsert(
    {
      user_id: user.id,
      access_token: encryptStoredSecret(tokenPlain),
      ad_account_id: adAccountId,
    },
    { onConflict: "user_id" },
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ config: { configured: true, ad_account_id: adAccountId } })
}
