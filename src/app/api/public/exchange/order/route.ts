import { NextResponse, type NextRequest } from "next/server";
import { decryptCredentials } from "@/lib/commerce/credentials";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { safeFetch } from "@/lib/webhooks/safe-fetch";
import { checkRateLimit, getClientIp, rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";

interface WooMeta { key?: string; value?: unknown; display_key?: string; display_value?: unknown }
interface WooAddress {
  first_name?: string; last_name?: string; phone?: string; email?: string;
  cpf?: string; address_1?: string; address_2?: string; postcode?: string;
  city?: string; state?: string; number?: string; neighborhood?: string;
}
interface WooLineItem {
  id?: number; product_id?: number; name?: string; quantity?: number;
  total?: string; meta_data?: WooMeta[]; image?: { src?: string } | null;
}
interface WooOrder {
  id?: number; number?: string; status?: string; date_created?: string;
  billing?: WooAddress; shipping?: WooAddress;
  meta_data?: WooMeta[]; line_items?: WooLineItem[];
}
interface DbLineItem { product_id?: number; name?: string; quantity?: number; size?: string; total?: number }
interface DbOrder {
  id: string; user_id: string; order_number: string | null;
  external_order_id: string | null; status: string;
  customer_email: string | null; customer_phone: string | null;
  line_items: DbLineItem[] | null; ordered_at: string; contact_id: string | null;
  contacts: {
    id: string; name: string; phone: string;
    metadata: { cpf?: string; address?: unknown } | null;
  } | null;
}

export async function GET(request: NextRequest) {
  // Unauthenticated lookup that fans out to WooCommerce with store
  // credentials — budget it per client IP.
  const limit = checkRateLimit(`public-exchange:${getClientIp(request)}`, RATE_LIMITS.publicLookup);
  if (!limit.success) return rateLimitResponse(limit);
  try {
    const orderNumberParam = request.nextUrl.searchParams.get("order_number");
    const cpfParam = request.nextUrl.searchParams.get("cpf");

    if (!orderNumberParam) {
      return NextResponse.json(
        { error: "Número do pedido é obrigatório." },
        { status: 400 }
      );
    }

    const cleanOrderNumber = orderNumberParam.replace(/#/g, "").trim();
    const cleanCpf = (cpfParam || "").replace(/\D/g, "");
    // Fail closed (T1b): order numbers are sequential/guessable, so
    // the full CPF is the proof of ownership. No CPF, no PII.
    if (cleanCpf.length !== 11) {
      return NextResponse.json(
        { error: "Informe o CPF completo do titular do pedido." },
        { status: 400 }
      );
    }
    const supabase = supabaseAdmin();

    // 1. Tentar buscar primeiro via WooCommerce se houver integração ativa
    let wooOrder: WooOrder | null = null;
    // Tenant binding: only use the direct Woo lookup when exactly
    // one tenant has an active store; otherwise it would be a guess
    // whose credentials/PII to serve.
    const { data: wooConfigs } = await supabase
      .from("integration_configs")
      .select("store_url, credentials, status, user_id")
      .eq("platform", "woocommerce")
      .eq("status", "active")
      .limit(2);
    const wooConfig = wooConfigs?.length === 1 ? wooConfigs[0] : null;

    if (wooConfig?.store_url && wooConfig?.credentials) {
      try {
        const { consumer_key, consumer_secret } = decryptCredentials(wooConfig.credentials);

        if (consumer_key && consumer_secret) {
          const baseUrl = wooConfig.store_url.replace(/\/+$/, "");
          const authHeader = `Basic ${Buffer.from(`${consumer_key}:${consumer_secret}`).toString("base64")}`;

          // Tentar buscar por ID direto
          // store_url is operator-supplied and credentials ride
          // along: SSRF-guarded, no redirect following.
          const res = await safeFetch(`${baseUrl}/wp-json/wc/v3/orders/${encodeURIComponent(cleanOrderNumber)}`, {
            headers: { Authorization: authHeader },
            signal: AbortSignal.timeout(15_000),
          }, { maxRedirects: 0 });

          if (res.ok) {
            wooOrder = (await res.json()) as WooOrder;
          }
        }
      } catch (e) {
        console.warn("[public/exchange/order] Falha ao consultar WooCommerce diretamente:", e);
      }
    }

    // 2. Se encontrou no WooCommerce
    if (wooOrder) {
      // Extrair meta_data útil
      const getMeta = (key: string) => {
        const item = wooOrder.meta_data?.find((m: WooMeta) => m.key === key || m.key === `_${key}`);
        return typeof item?.value === "string" ? item.value : "";
      };

      const orderCpf = (wooOrder.billing?.cpf || getMeta("billing_cpf") || "").replace(/\D/g, "");

      if (!orderCpf || cleanCpf !== orderCpf) {
        return NextResponse.json(
          { error: "O CPF informado não confere com o titular deste pedido." },
          { status: 403 }
        );
      }

      const shipping = wooOrder.shipping?.address_1 ? wooOrder.shipping : wooOrder.billing;
      const streetNumber = shipping?.number || getMeta("shipping_number") || getMeta("billing_number") || "";
      const neighborhood = shipping?.neighborhood || getMeta("shipping_neighborhood") || getMeta("billing_neighborhood") || "";

      const items = (wooOrder.line_items || []).map((li: WooLineItem) => {
        // Encontrar variação de tamanho nas meta_data
        let size = "";
        if (Array.isArray(li.meta_data)) {
          const sizeMeta = li.meta_data.find((m: WooMeta) =>
            /tamanho|size|pa_tamanho/i.test(m.key || "") || /tamanho/i.test(m.display_key || "")
          );
          if (sizeMeta) {
            size = String(sizeMeta.display_value || sizeMeta.value || "");
          }
        }

        return {
          id: li.id,
          product_id: li.product_id,
          name: li.name,
          quantity: li.quantity,
          original_size: size || "Padrão",
          price: parseFloat(li.total || "0"),
          image: li.image?.src || null,
        };
      });

      return NextResponse.json({
        found: true,
        source: "woocommerce",
        order: {
          order_number: String(wooOrder.number || wooOrder.id),
          customer_name: `${wooOrder.billing?.first_name || ""} ${wooOrder.billing?.last_name || ""}`.trim(),
          customer_phone: wooOrder.billing?.phone || "",
          customer_email: wooOrder.billing?.email || "",
          customer_cpf: `***.***.***-${orderCpf.slice(-2)}`,
          status: wooOrder.status,
          date_created: wooOrder.date_created,
          shipping_address: {
            cep: (shipping?.postcode || "").replace(/\D/g, ""),
            logradouro: shipping?.address_1 || "",
            numero: streetNumber,
            complemento: shipping?.address_2 || "",
            bairro: neighborhood,
            cidade: shipping?.city || "",
            uf: shipping?.state || "",
          },
          items,
        },
      });
    }

    // 3. Fallback: Buscar na tabela orders local do Supabase.
    // Two .eq() queries (never interpolated .or()), then exact CPF
    // match; ambiguous cross-tenant matches are refused.
    const orderSelect = `
        id, user_id, order_number, external_order_id, status,
        customer_email, customer_phone, line_items, ordered_at, contact_id,
        contacts ( id, name, phone, metadata )
      `;
    const [byNumber, byExternal] = await Promise.all([
      supabase.from("orders").select(orderSelect).eq("order_number", cleanOrderNumber).limit(5),
      supabase.from("orders").select(orderSelect).eq("external_order_id", cleanOrderNumber).limit(5),
    ]);
    const candidates = ([...(byNumber.data ?? []), ...(byExternal.data ?? [])] as unknown as DbOrder[]).filter(
      (o: DbOrder, i: number, arr: DbOrder[]) => arr.findIndex((x) => x.id === o.id) === i,
    );
    const cpfOf = (o: DbOrder) =>
      String(o.contacts?.metadata?.cpf ?? "").replace(/\D/g, "");
    const verified = candidates.filter((o: DbOrder) => cpfOf(o) === cleanCpf);
    const dbOrder: DbOrder | null = verified.length === 1 ? verified[0] : null;

    if (!dbOrder) {
      return NextResponse.json(
        candidates.length > 0
          ? { error: "O CPF informado não confere com o titular deste pedido." }
          : { found: false, message: "Pedido não localizado. Preencha os campos manualmente." },
        { status: candidates.length > 0 ? 403 : 404 }
      );
    }

    const contact = dbOrder.contacts;
    const contactMeta = contact?.metadata || {};
    const contactCpf = (contactMeta.cpf || "").replace(/\D/g, "");

    const items = (dbOrder.line_items || []).map((li: DbLineItem, idx: number) => ({
      id: li.product_id || idx,
      name: li.name || "Produto",
      quantity: li.quantity || 1,
      original_size: li.size || "Padrão",
      price: li.total || 0,
    }));

    return NextResponse.json({
      found: true,
      source: "supabase",
      order: {
        order_number: dbOrder.order_number || dbOrder.external_order_id,
        customer_name: contact?.name || "",
        customer_phone: dbOrder.customer_phone || contact?.phone || "",
        customer_email: dbOrder.customer_email || "",
        customer_cpf: `***.***.***-${contactCpf.slice(-2)}`,
        status: dbOrder.status,
        date_created: dbOrder.ordered_at,
        shipping_address: contactMeta.address || null,
        items,
      },
    });
  } catch (err) {
    console.error("[public/exchange/order] Erro:", err);
    return NextResponse.json(
      { error: "Erro ao buscar pedido. Você pode preencher manualmente." },
      { status: 500 }
    );
  }
}
