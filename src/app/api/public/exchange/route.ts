import { NextResponse, type NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { checkRateLimit, getClientIp, rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  const limit = checkRateLimit(
    `public-exchange-post:${getClientIp(request)}`,
    RATE_LIMITS.publicLookup,
  );
  if (!limit.success) return rateLimitResponse(limit);
  try {
    const body = await request.json();
    const {
      order_number,
      customer_name,
      customer_phone,
      customer_email,
      customer_cpf,
      type = "troca",
      reason,
      items,
      sender_address,
      bank_info,
    } = body;

    if (!order_number || !customer_phone || !customer_name) {
      return NextResponse.json(
        { error: "Número do pedido, nome e telefone WhatsApp são obrigatórios." },
        { status: 400 }
      );
    }

    if (!sender_address || !sender_address.cep || !sender_address.logradouro) {
      return NextResponse.json(
        { error: "Endereço com CEP e logradouro é obrigatório para postagem reversa." },
        { status: 400 }
      );
    }

    const cleanPhone = customer_phone.replace(/\D/g, "");
    const cleanCpf = String(customer_cpf ?? "").replace(/\D/g, "");
    if (cleanCpf.length !== 11) {
      return NextResponse.json(
        { error: "Informe o CPF completo do titular do pedido." },
        { status: 400 }
      );
    }
    const supabase = supabaseAdmin();
    const orderNumber = String(order_number).replace(/#/g, "").trim();

    // Link only on exact CPF proof against the order's contact
    // (T1b). Unverified requests are still recorded for the single
    // store tenant, but unlinked and without bank_info, so a forged
    // request cannot attach to a victim's order or divert a refund.
    let contactId: string | null = null;
    let orderId: string | null = null;
    let userId: string | null = null;
    let verified = false;

    const { data: orderRows } = await supabase
      .from("orders")
      .select("id, contact_id, user_id, contacts ( metadata )")
      .eq("order_number", orderNumber)
      .limit(5);
    interface OrderRow {
      id: string; contact_id: string | null; user_id: string;
      contacts: { metadata: { cpf?: string } | null } | null;
    }
    const verifiedOrders = ((orderRows ?? []) as unknown as OrderRow[]).filter(
      (o) => String(o.contacts?.metadata?.cpf ?? "").replace(/\D/g, "") === cleanCpf,
    );
    if (verifiedOrders.length === 1) {
      orderId = verifiedOrders[0].id;
      contactId = verifiedOrders[0].contact_id;
      userId = verifiedOrders[0].user_id;
      verified = true;
    } else {
      const { data: wooConfigs } = await supabase
        .from("integration_configs")
        .select("user_id")
        .eq("platform", "woocommerce")
        .eq("status", "active")
        .limit(2);
      if (wooConfigs?.length === 1) userId = wooConfigs[0].user_id;
    }
    if (!userId) {
      return NextResponse.json(
        { error: "Não foi possível validar o pedido. Confira número e CPF." },
        { status: 403 }
      );
    }

    // Dedupe: an open request for the same order+phone is returned
    // instead of stacking duplicates (spam / double-submit).
    const { data: openExisting } = await supabase
      .from("exchanges")
      .select("id, order_number, status")
      .eq("user_id", userId)
      .eq("order_number", orderNumber)
      .eq("customer_phone", cleanPhone)
      .in("status", ["solicitado", "codigo_gerado"])
      .limit(1)
      .maybeSingle();
    if (openExisting) {
      return NextResponse.json({
        success: true,
        exchange_id: openExisting.id,
        order_number: openExisting.order_number,
        message: "Já existe uma solicitação aberta para este pedido. Nossa equipe entrará em contato via WhatsApp.",
      });
    }

    // 2. Montar objeto da solicitação de troca/devolução
    const exchangeRecord = {
      order_number: String(order_number).replace(/#/g, "").trim(),
      customer_name: customer_name.trim(),
      customer_phone: cleanPhone,
      status: "solicitado",
      contact_id: contactId,
      order_id: orderId,
      user_id: userId,
      reason: [
        `${type.toUpperCase()}: ${reason || "Não especificado"}`,
        `CPF: ***.***.***-${cleanCpf.slice(-2)}`,
        verified ? "" : "NÃO VERIFICADO (sem vínculo com pedido)",
        customer_email ? `Email: ${customer_email}` : "",
      ].filter(Boolean).join(" | "),
      items: Array.isArray(items) ? items : [],
      sender_address: {
        ...sender_address,
        cpf: customer_cpf,
        email: customer_email,
        bank_info: verified ? bank_info || null : null,
      },
      recipient_address: {
        nome: "DLY INDUSTRIA E COMERCIO DE CONFECCOES LTDA",
        logradouro: "RUA 21 DE JUNHO",
        numero: "1837",
        bairro: "CENTRO",
        cidade: "ILHOTA",
        uf: "SC",
        cep: "88320001",
      },
    };

    const { data, error } = await supabase
      .from("exchanges")
      .insert(exchangeRecord)
      .select("id, order_number, status, created_at")
      .single();

    if (error) {
      console.error("[public/exchange] Error creating exchange record:", error);
      return NextResponse.json(
        { error: "Não foi possível registrar a solicitação no banco de dados." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      exchange_id: data.id,
      order_number: data.order_number,
      message: "Solicitação registrada com sucesso! Nossa equipe entrará em contato via WhatsApp.",
    });
  } catch (err) {
    console.error("[public/exchange] Unexpected error:", err);
    return NextResponse.json(
      { error: (err instanceof Error ? err.message : "") || "Erro interno do servidor ao processar solicitação." },
      { status: 500 }
    );
  }
}
