"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { CommandPalette } from "@/components/layout/command-palette";
import { TotalUnreadProvider } from "@/hooks/use-total-unread";

// Auth-gated dashboard shell. Extracted from the layout so the layout
// itself can stay a server component and export metadata (noindex) —
// client components can't export Next's metadata object.

import { useTranslation } from "@/hooks/use-translation";

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const mainRef = useRef<HTMLElement>(null);
  const { t } = useTranslation();

  // O <main> é o container de scroll e sobrevive à navegação (layout
  // persistente) — sem isto, a tela nova abre na posição de scroll da
  // anterior. Reseta só o main; panes internos (lista/thread da
  // caixa de entrada) têm scroll próprio e não são tocados.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  // Sidebar drawer state — only used on mobile. On lg+ the sidebar is
  // always visible and this stays at `false` (ignored by the component).
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  useEffect(() => {
    if (!loading && !user) {
      router.push("/login");
    }
  }, [user, loading, router]);

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex h-dvh items-center justify-center bg-slate-950"
      >
        <div className="flex flex-col items-center gap-3">
          <div
            aria-hidden
            className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent"
          />
          <p className="text-sm text-slate-400">{t("common.loading")}</p>
        </div>
      </div>
    );
  }

  if (!user) return null;

  // TotalUnreadProvider mounts only once the user is known (this
  // branch), so its single count query + realtime channel serve the
  // sidebar badge and the inbox chip from one source.
  return (
    <TotalUnreadProvider>
    <div className="flex h-dvh overflow-hidden bg-slate-950">
      <Sidebar open={sidebarOpen} onClose={closeSidebar} />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Header onOpenSidebar={() => setSidebarOpen(true)} />
        {/* Thinner horizontal padding on mobile so cards have room to breathe. */}
        <main
          ref={mainRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-slate-950 p-4 sm:p-6"
        >
          {children}
        </main>
      </div>
      <CommandPalette />
    </div>
    </TotalUnreadProvider>
  );
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <DashboardShellInner>{children}</DashboardShellInner>
    </AuthProvider>
  );
}
