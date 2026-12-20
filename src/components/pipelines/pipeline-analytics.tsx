"use client";

import { useMemo } from "react";
import type { Deal, PipelineStage } from "@/types";
import {
  DollarSign,
  TrendingUp,
  Target,
  BarChart3,
  Trophy,
  XCircle,
  Info,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTranslation } from "@/hooks/use-translation";
import { formatCurrencyBRL, formatNumber } from "@/lib/format";

interface PipelineAnalyticsProps {
  stages: PipelineStage[];
  deals: Deal[];
}

function formatCurrency(value: number, locale: string) {
  // pt: BRL sem centavos pelo helper central ("R$ 0", nunca "R$0");
  // en mantém USD como antes.
  if (locale.startsWith("pt")) {
    return formatCurrencyBRL(value, { locale, cents: false });
  }
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value);
}

/**
 * Weighted pipeline value: value × per-stage probability.
 * First stage ≈ 10%, stages interpolate up to 90% before the final stage,
 * final stage (Won) = 100%. Lost deals excluded.
 */
function computeStageProbability(
  stage: PipelineStage,
  sortedStages: PipelineStage[],
): number {
  const n = sortedStages.length;
  if (n <= 1) return 1;
  const index = sortedStages.findIndex((s) => s.id === stage.id);
  if (index < 0) return 0;
  if (index === n - 1) return 1;
  const slots = n - 1;
  if (slots <= 1) return 0.1;
  const t = index / (slots - 1);
  return 0.1 + t * (0.9 - 0.1);
}

export function PipelineAnalytics({ stages, deals }: PipelineAnalyticsProps) {
  const { locale, t } = useTranslation();
  const sortedStages = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position),
    [stages],
  );

  const stats = useMemo(() => {
    const active = deals.filter((d) => d.status !== "lost");
    const openDeals = active.filter((d) => d.status !== "won");

    const totalCount = active.length;
    const totalValue = active.reduce((sum, d) => sum + Number(d.value || 0), 0);
    const avgValue = totalCount > 0 ? totalValue / totalCount : 0;

    const stageById = new Map(sortedStages.map((s) => [s.id, s]));
    const weightedValue = openDeals.reduce((sum, d) => {
      const stage = stageById.get(d.stage_id);
      if (!stage) return sum;
      const prob = computeStageProbability(stage, sortedStages);
      return sum + Number(d.value || 0) * prob;
    }, 0);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thisMonth = (d: Deal) => {
      const ts = d.updated_at ?? d.created_at;
      return ts ? new Date(ts) >= monthStart : false;
    };
    const wonThisMonth = deals.filter(
      (d) => d.status === "won" && thisMonth(d),
    ).length;
    const lostThisMonth = deals.filter(
      (d) => d.status === "lost" && thisMonth(d),
    ).length;

    return {
      totalCount,
      totalValue,
      avgValue,
      weightedValue,
      wonThisMonth,
      lostThisMonth,
    };
  }, [deals, sortedStages]);

  return (
    <TooltipProvider>
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:grid-cols-3 xl:grid-cols-6">
        <Metric
          icon={<BarChart3 className="h-4 w-4 text-slate-400" />}
          label={t("pipelines.analytics.totalDeals")}
          value={formatNumber(stats.totalCount, { locale })}
          tooltip={t("pipelines.analytics.totalDealsTooltip")}
        />
        <Metric
          icon={<DollarSign className="h-4 w-4 text-primary" />}
          label={t("pipelines.analytics.pipelineValue")}
          value={formatCurrency(stats.totalValue, locale)}
          tooltip={t("pipelines.analytics.pipelineValueTooltip")}
        />
        <Metric
          icon={<Target className="h-4 w-4 text-blue-400" />}
          label={t("pipelines.analytics.avgDealSize")}
          value={formatCurrency(stats.avgValue, locale)}
          tooltip={t("pipelines.analytics.avgDealSizeTooltip")}
        />
        <Metric
          icon={<TrendingUp className="h-4 w-4 text-purple-400" />}
          label={t("pipelines.analytics.weightedValue")}
          value={formatCurrency(stats.weightedValue, locale)}
          tooltip={t("pipelines.analytics.weightedValueTooltip")}
        />
        <Metric
          icon={<Trophy className="h-4 w-4 text-primary" />}
          label={t("pipelines.analytics.wonThisMonth")}
          value={formatNumber(stats.wonThisMonth, { locale })}
          tooltip={t("pipelines.analytics.wonThisMonthTooltip")}
        />
        <Metric
          icon={<XCircle className="h-4 w-4 text-red-400" />}
          label={t("pipelines.analytics.lostThisMonth")}
          value={formatNumber(stats.lostThisMonth, { locale })}
          tooltip={t("pipelines.analytics.lostThisMonthTooltip")}
        />
      </div>
    </TooltipProvider>
  );
}

interface MetricProps {
  icon: React.ReactNode;
  label: string;
  value: string;
  tooltip: string;
}

function Metric({ icon, label, value, tooltip }: MetricProps) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg bg-slate-800/50 p-3">
      <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-slate-400">
        {icon}
        <span>{label}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("pipelines.analytics.howCalculated").replace("{label}", label)}
                className="ml-auto flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:text-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            }
          >
            <Info className="h-3 w-3" />
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-left">
            {tooltip}
          </TooltipContent>
        </Tooltip>
      </div>
      <p className="mt-1 text-base font-semibold text-white">{value}</p>
    </div>
  );
}
