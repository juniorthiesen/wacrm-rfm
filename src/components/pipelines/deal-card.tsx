"use client";

import type { Deal, PipelineStage } from "@/types";
import { Calendar, Check, X } from "lucide-react";
import { useTranslation } from "@/hooks/use-translation";
import { formatPhone } from "@/lib/contacts/phone";
import { formatCurrencyBRL } from "@/lib/format";

interface DealCardProps {
  deal: Deal;
  stage: PipelineStage | null;
  onEdit: (deal: Deal) => void;
  isOverlay?: boolean;
  /** Alça de arrastar (F21) — só ela captura o toque p/ drag. */
  dragHandle?: React.ReactNode;
}

function formatCurrency(value: number, locale: string, currency?: string) {
  const isPt = locale.startsWith("pt");
  const targetCurrency = currency || (isPt ? "BRL" : "USD");
  if (targetCurrency === "BRL") {
    return formatCurrencyBRL(Number(value || 0), { locale, cents: false });
  }
  return new Intl.NumberFormat(isPt ? "pt-BR" : locale, {
    style: "currency",
    currency: targetCurrency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number(value || 0));
}

function formatDate(dateStr: string, locale: string) {
  return new Date(dateStr).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function initials(name?: string, fallback?: string) {
  const source = (name || fallback || "?").trim();
  if (!source) return "?";
  return source.charAt(0).toUpperCase();
}

export function DealCard({ deal, stage, onEdit, isOverlay, dragHandle }: DealCardProps) {
  const { locale, t } = useTranslation();
  const contactLabel =
    deal.contact?.name || formatPhone(deal.contact?.phone) || t("pipelines.noContact");
  const assigneeLabel = deal.assignee?.full_name || null;

  return (
    <div
      className={`group relative w-full rounded-xl border border-slate-700/50 bg-slate-800/70 shadow-sm transition-all ${
        isOverlay
          ? "shadow-xl"
          : "hover:-translate-y-0.5 hover:border-slate-600 hover:bg-slate-800 hover:shadow-lg"
      }`}
    >
      {/* Alça fora do botão de edição (F21): só ela captura o toque. */}
      {dragHandle && (
        <div className="absolute right-1 top-1 z-10">{dragHandle}</div>
      )}
      <button
        type="button"
        onClick={(e) => {
          if (isOverlay) return;
          e.stopPropagation();
          onEdit(deal);
        }}
        aria-label={`Editar negócio "${deal.title}"`}
        className={`w-full cursor-pointer px-3 py-3 text-left ${dragHandle ? "pr-10" : ""}`}
      >
      <div className="flex items-start justify-between gap-2">
        <span
          aria-hidden
          className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: stage?.color ?? "#94a3b8" }}
        />
        <h4 className="flex-1 text-sm font-semibold leading-snug text-white break-words">
          {deal.title}
        </h4>
        {deal.status === "won" && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
            <Check className="h-3 w-3" />
            {t("pipelines.statusWon")}
          </span>
        )}
        {deal.status === "lost" && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-semibold text-red-400">
            <X className="h-3 w-3" />
            {t("pipelines.statusLost")}
          </span>
        )}
      </div>

      {/* Contact row */}
      <div className="mt-2 flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-700 text-xs font-semibold text-slate-200">
          {initials(deal.contact?.name, deal.contact?.phone ?? undefined)}
        </span>
        <span className="truncate text-xs text-slate-400">{contactLabel}</span>
      </div>

      <div className="mt-2 flex items-center justify-between">
        <span className="text-sm font-bold text-primary">
          {formatCurrency(deal.value, locale, deal.currency)}
        </span>
        {deal.expected_close_date && (
          <span className="flex items-center gap-1 text-xs text-slate-500">
            <Calendar className="h-3 w-3" />
            {formatDate(deal.expected_close_date, locale)}
          </span>
        )}
      </div>

      {assigneeLabel && (
        <div className="mt-2 flex items-center justify-end">
          <span
            title={assigneeLabel}
            className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary"
          >
            {initials(assigneeLabel)}
          </span>
        </div>
      )}
      </button>
    </div>
  );
}
