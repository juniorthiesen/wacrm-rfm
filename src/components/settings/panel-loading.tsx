"use client";

import { Loader2 } from "lucide-react";
import { useTranslation } from "@/hooks/use-translation";

/**
 * The single loading pattern for settings panels (V4): spinner + label,
 * announced to assistive tech. Dashboard widgets keep skeletons (they
 * have a known shape); panels use this instead of ad-hoc
 * spinner-only / "Carregando..." variants.
 */
export function PanelLoading() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400"
    >
      <Loader2 className="size-5 animate-spin text-primary" aria-hidden />
      {t("common.loading")}
    </div>
  );
}
