"use client";

import { useTranslation } from "@/hooks/use-translation";
import { Menu, Search } from "lucide-react";
import { openCommandPalette } from "@/components/layout/command-palette";

interface HeaderProps {
  /** Wired to the shell's drawer state. Used only on mobile — the
   *  hamburger button is hidden on lg+. */
  onOpenSidebar?: () => void;
}

export function Header({ onOpenSidebar }: HeaderProps) {
  const { t } = useTranslation();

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
        Page title lives in each page's own <h1> (V2) — the topbar
        does not repeat it (nem sr-only: leitor de tela anunciava
        "Painel" duas vezes). Topbar space goes to global search
        (F26); the account menu lives only in the sidebar (F7).
      */}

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
