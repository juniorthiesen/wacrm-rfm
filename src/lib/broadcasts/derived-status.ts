/**
 * Honest broadcast status derivation (Impeccable V9) + cost estimate
 * constant (F24).
 *
 * The stored `status` only says the sending loop finished ("sent").
 * Showing a green "Enviado" when 0% was delivered undermines trust, so
 * the label shown to the operator is derived from the counters too.
 */

export interface BroadcastCounters {
  status: string;
  total_recipients: number;
  sent_count: number;
  delivered_count: number;
  failed_count: number;
}

export interface DerivedBroadcastStatus {
  /** PT-BR label to display instead of the raw stored status. */
  label: string;
  /** Extra honest context, e.g. why "Enviado" is not the whole story. */
  note: string | null;
  /** True when the derived state should not use the success styling. */
  warn: boolean;
}

const BASE_LABELS: Record<string, string> = {
  draft: "Rascunho",
  scheduled: "Agendado",
  sending: "Enviando",
  paused: "Pausado",
  sent: "Enviado",
  failed: "Falhou",
};

export function deriveBroadcastStatus(
  b: BroadcastCounters,
): DerivedBroadcastStatus {
  const base = BASE_LABELS[b.status] ?? b.status;
  if (b.status !== "sent") return { label: base, note: null, warn: false };

  const total = b.total_recipients ?? 0;
  const delivered = b.delivered_count ?? 0;
  const failed = b.failed_count ?? 0;
  const sent = b.sent_count ?? 0;

  if (total > 0 && delivered === 0 && failed >= total) {
    return {
      label: "Falhou na entrega",
      note: "Nenhuma mensagem foi entregue.",
      warn: true,
    };
  }
  if (total > 0 && delivered === 0 && sent === 0) {
    return {
      label: "Sem entregas registradas",
      note: "O disparo terminou, mas não há envios nem entregas confirmados.",
      warn: true,
    };
  }
  if (total > 0 && delivered === 0) {
    return {
      label: "Enviado, sem entrega confirmada",
      note: "A Meta aceitou as mensagens, mas nenhuma entrega foi confirmada ainda.",
      warn: true,
    };
  }
  if (failed > 0) {
    return {
      label: base,
      note: `${failed.toLocaleString("pt-BR")} ${failed === 1 ? "falha" : "falhas"} de entrega.`,
      warn: false,
    };
  }
  return { label: base, note: null, warn: false };
}

/**
 * Illustrative per-message cost used ONLY as the editable starting
 * point for the confirmation estimate. This is NOT an official Meta
 * price: real pricing varies by template category, country and the
 * current Meta rate card. The operator can overwrite it in the wizard
 * (persisted locally) with the value from their own Meta billing.
 */
export const ESTIMATED_COST_PER_MESSAGE_BRL = 0.25;

export function estimateBroadcastCostBRL(
  recipients: number,
  costPerMessageBRL: number = ESTIMATED_COST_PER_MESSAGE_BRL,
): number {
  if (!Number.isFinite(recipients) || recipients <= 0) return 0;
  if (!Number.isFinite(costPerMessageBRL) || costPerMessageBRL < 0) return 0;
  return recipients * costPerMessageBRL;
}

export function formatBRL(value: number): string {
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}
