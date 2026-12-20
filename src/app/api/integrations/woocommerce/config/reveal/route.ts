import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { decryptWebhookSecret } from "@/lib/commerce/credentials"
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit"

/**
 * POST /api/integrations/woocommerce/config/reveal
 * Explicit operator action: returns the owner's own webhook secret so
 * it can be pasted into WordPress. Config GET/PUT never include it.
 * Authenticated, owner-scoped, rate-limited, no-store.
 */
export async function POST() {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const limit = checkRateLimit(
    `woo-reveal:${user.id}`,
    RATE_LIMITS.whatsappAdmin,
  )
  if (!limit.success) return rateLimitResponse(limit)

  const { data, error } = await supabase
    .from("integration_configs")
    .select("webhook_secret")
    .eq("user_id", user.id)
    .eq("platform", "woocommerce")
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data?.webhook_secret) {
    return NextResponse.json({ error: "No webhook secret configured" }, { status: 404 })
  }
  return NextResponse.json(
    { webhook_secret: decryptWebhookSecret(data.webhook_secret) },
    { headers: { "Cache-Control": "no-store" } },
  )
}
