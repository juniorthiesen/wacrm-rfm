"use client";

import { usePathname } from "next/navigation";
import { useTranslation } from "@/hooks/use-translation";
import { Menu, Search } from "lucide-react";
import { openCommandPalette } from "@/components/layout/command-palette";

// Complete title map (F7): every sidebar screen, matched by longest
// prefix so sub-routes (e.g. /flows/[id]/runs, /ai-agent/knowledge)
// keep their section title instead of falling back to the dashboard.
const titleKeyMap: Record<string, string> = {
  "/dashboard": "nav.dashboard",
  "/inbox": "nav.inbox",
  "/contacts": "nav.contacts",
  "/pipelines": "nav.pipelines",
  "/broadcasts": "nav.broadcasts",
  "/automations": "nav.automations",
  "/flows": "nav.flows",
  "/mensurar": "nav.mensurar",
  "/rfm": "nav.rfm",
  "/audiences": "nav.audiences",
  "/ai-agent": "nav.aiAgent",
  "/settings": "nav.settings",
};

interface HeaderProps {
  /** Wired to the shell's drawer state. Used only on mobile — the
   *  hamburger button is hidden on lg+. */
  onOpenSidebar?: () => void;
}

export function Header({ onOpenSidebar }: HeaderProps) {
  const pathname = usePathname();
  const { t } = useTranslation();

  const titlePath = Object.keys(titleKeyMap)
    .filter((path) => pathname === path || pathname.startsWith(`${path}/`))
    .sort((a, b) => b.length - a.length)[0];
  const title = titlePath ? t(titleKeyMap[titlePath]) : t("nav.dashboard");

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-950 px-4 lg:px-6">
      {/* Hamburger — mobile only, 44×44 hit target. */}
      <button
        type="button"
        onClick={onOpenSidebar}
        aria-label={t("nav.openMenu")}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-slate-800 hover:text-white lg:hidden"
      >
        <Menu className="h-5 w-5" aria-hidden />
      </button>

      {/*
        Page title lives in each page's own <h1> (V2) — repeating it in
        the topbar duplicated the heading. Kept sr-only here so the
        current section is still announced / findable, and the visible
        topbar space goes to global search (F26). The account menu
        lives only in the sidebar (F7).
      */}
      <p className="sr-only">{title}</p>

      <button
        type="button"
        onClick={openCommandPalette}
        aria-label={`${t("nav.search")} (${t("nav.searchShortcut")})`}
        className="flex min-h-11 min-w-11 items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 text-sm text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200 sm:min-w-64"
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <span className="hidden flex-1 text-left sm:inline">
          {t("nav.search")}
        </span>
        <kbd className="hidden shrink-0 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-300 sm:inline">
          {t("nav.searchShortcut")}
        </kbd>
      </button>
    </header>
  );
}
