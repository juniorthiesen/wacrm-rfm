"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { useTranslation } from "@/hooks/use-translation";
import {
  LayoutDashboard,
  MessageSquare,
  Users,
  GitBranch,
  Radio,
  Zap,
  Workflow,
  Settings,
  LogOut,
  User,
  X,
  BarChart2,
  Target,
  Sparkles,
  Filter,
  LifeBuoy,
  Pencil,
} from "lucide-react";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HelpDialog, openHelp } from "@/components/layout/help-dialog";
import {
  BUSINESS_NAME_EVENT,
  BUSINESS_NAME_KEY,
  readBusinessName,
} from "@/components/layout/business-name";

interface NavItem {
  href: string;
  labelKey: string;
  icon: typeof LayoutDashboard;
  beta?: boolean;
  /** One-line difference hint (tooltip) for the automation doors. */
  hintKey?: string;
}

interface NavGroup {
  /** Translation key for the group heading; null = ungrouped (dashboard). */
  labelKey: string | null;
  items: NavItem[];
}

// Grouped by job (F6): attend → sell → automate → measure → configure.
// Every screen from the flat list is kept.
const navGroups: NavGroup[] = [
  {
    labelKey: null,
    items: [
      { href: "/dashboard", labelKey: "nav.dashboard", icon: LayoutDashboard },
    ],
  },
  {
    labelKey: "nav.groups.attend",
    items: [
      { href: "/inbox", labelKey: "nav.inbox", icon: MessageSquare },
      { href: "/contacts", labelKey: "nav.contacts", icon: Users },
    ],
  },
  {
    labelKey: "nav.groups.sell",
    items: [
      { href: "/pipelines", labelKey: "nav.pipelines", icon: GitBranch },
      { href: "/broadcasts", labelKey: "nav.broadcasts", icon: Radio },
      { href: "/audiences", labelKey: "nav.audiences", icon: Filter },
    ],
  },
  {
    labelKey: "nav.groups.automate",
    items: [
      {
        href: "/automations",
        labelKey: "nav.automations",
        icon: Zap,
        hintKey: "nav.hints.automations",
      },
      {
        href: "/flows",
        labelKey: "nav.flows",
        icon: Workflow,
        beta: true,
        hintKey: "nav.hints.flows",
      },
      {
        href: "/ai-agent",
        labelKey: "nav.aiAgent",
        icon: Sparkles,
        beta: true,
        hintKey: "nav.hints.aiAgent",
      },
    ],
  },
  {
    labelKey: "nav.groups.measure",
    items: [
      { href: "/mensurar", labelKey: "nav.mensurar", icon: BarChart2 },
      { href: "/rfm", labelKey: "nav.rfm", icon: Target },
    ],
  },
];

interface SidebarProps {
  /** Controlled on mobile by the Header's hamburger button. Ignored on lg+. */
  open?: boolean;
  onClose?: () => void;
}

export function Sidebar({ open = false, onClose }: SidebarProps) {
  const pathname = usePathname();
  const { profile, signOut } = useAuth();
  const totalUnread = useTotalUnread();
  const { t } = useTranslation();
  const [businessName, setBusinessName] = useState("");

  useEffect(() => {
    const sync = () => setBusinessName(readBusinessName());
    sync();
    const onStorage = (e: StorageEvent) => {
      if (e.key === BUSINESS_NAME_KEY) sync();
    };
    window.addEventListener(BUSINESS_NAME_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(BUSINESS_NAME_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Close the drawer when route changes — users opened it to navigate,
  // so once they pick a destination the drawer should get out of the way.
  useEffect(() => {
    onClose?.();
    // Only pathname drives this — onClose identity doesn't need to re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Lock body scroll and allow Escape to close while the drawer is open on
  // mobile. No-ops on desktop because the sidebar isn't positioned there.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const isActive = (href: string) =>
    pathname === href ||
    (href !== "/dashboard" && pathname.startsWith(href));

  const rowClass = (active: boolean) =>
    cn(
      // Taller on mobile so fingers can hit the row reliably (≥44px).
      "flex min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors lg:min-h-9 lg:py-2",
      active
        ? "bg-primary/10 text-primary"
        : "text-slate-300 hover:bg-slate-800 hover:text-white",
    );

  const renderItem = (item: NavItem) => {
    const active = isActive(item.href);
    const showUnread = item.href === "/inbox" && totalUnread > 0;
    return (
      <li key={item.href}>
        <Link
          href={item.href}
          aria-current={active ? "page" : undefined}
          title={item.hintKey ? t(item.hintKey) : undefined}
          className={rowClass(active)}
        >
          <item.icon className="h-4 w-4 shrink-0" aria-hidden />
          <span className="flex-1">{t(item.labelKey)}</span>
          {item.beta && (
            <span
              aria-label={t("nav.betaFeature")}
              className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold uppercase leading-none tracking-wide text-amber-300"
            >
              Beta
            </span>
          )}
          {showUnread && (
            <span
              aria-live="polite"
              aria-label={
                totalUnread === 1
                  ? t("nav.unreadOne")
                  : t("nav.unreadMany").replace("{count}", String(totalUnread))
              }
              className="inline-flex min-w-6 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold leading-none tabular-nums text-primary-foreground"
            >
              {totalUnread > 99 ? "99+" : totalUnread}
            </span>
          )}
        </Link>
      </li>
    );
  };

  const settingsActive = isActive("/settings");

  return (
    <>
      {/* Backdrop — only exists on mobile and only when open. */}
      <button
        type="button"
        aria-label={t("nav.closeMenu")}
        onClick={onClose}
        className={cn(
          "fixed inset-0 z-30 bg-slate-950/70 backdrop-blur-sm transition-opacity lg:hidden",
          open
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0",
        )}
      />

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex h-full w-64 flex-col border-r border-slate-800 bg-slate-900",
          "transition-transform duration-200 ease-out will-change-transform",
          open ? "translate-x-0" : "-translate-x-full",
          "lg:static lg:z-0 lg:w-60 lg:translate-x-0 lg:transition-none",
        )}
        aria-label={t("nav.primaryNav")}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-800 px-4">
          <Link href="/dashboard" className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <MessageSquare className="h-4 w-4" aria-hidden />
            </div>
            <span className="truncate text-sm font-semibold text-white">
              {businessName || t("nav.logoText")}
            </span>
          </Link>
          {!businessName && (
            <Link
              href="/settings?tab=appearance"
              aria-label={t("nav.setBusinessName")}
              title={t("nav.setBusinessName")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-800 hover:text-white"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </Link>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("nav.closeMenu")}
            className="flex h-11 w-11 items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 hover:text-white lg:hidden"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto overscroll-contain px-3 py-4">
          {navGroups.map((group, groupIndex) => (
            <div key={group.labelKey ?? "top"} className={groupIndex > 0 ? "mt-5" : undefined}>
              {group.labelKey && (
                <p className="px-3 pb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  {t(group.labelKey)}
                </p>
              )}
              <ul className="flex flex-col gap-1">
                {group.items.map(renderItem)}
              </ul>
            </div>
          ))}

          <div className="mt-5">
            <p className="px-3 pb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t("nav.groups.configure")}
            </p>
            <ul className="flex flex-col gap-1">
              <li>
                <Link
                  href="/settings"
                  aria-current={settingsActive ? "page" : undefined}
                  className={rowClass(settingsActive)}
                >
                  <Settings className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1">{t("nav.settings")}</span>
                </Link>
              </li>
              <li>
                <button
                  type="button"
                  onClick={openHelp}
                  className={cn(rowClass(false), "w-full text-left")}
                >
                  <LifeBuoy className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1">{t("nav.help")}</span>
                </button>
              </li>
            </ul>
          </div>
        </nav>

        {/* The single account menu (F7) — header no longer duplicates it. */}
        <div className="shrink-0 border-t border-slate-800 p-3">
          <DropdownMenu>
            <DropdownMenuTrigger className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-slate-800/60 focus:bg-slate-800/60 focus:outline-none data-popup-open:bg-slate-800/60">
              <Avatar className="size-8 shrink-0">
                {profile?.avatar_url ? (
                  <AvatarImage
                    src={profile.avatar_url}
                    alt={profile.full_name ?? ""}
                  />
                ) : null}
                <AvatarFallback className="bg-primary/10 text-sm font-medium text-primary">
                  {profile?.full_name?.charAt(0)?.toUpperCase() ??
                    profile?.email?.charAt(0)?.toUpperCase() ??
                    "U"}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-white">
                  {profile?.full_name ??
                    profile?.email ??
                    t("settings.profile.roleUser")}
                </p>
                <p className="truncate text-xs text-slate-400">
                  {profile?.email ?? ""}
                </p>
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              side="top"
              sideOffset={6}
              className="min-w-56 bg-slate-900 text-slate-100 ring-slate-700"
            >
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings?tab=profile"
                    onClick={onClose}
                    className="text-slate-200 focus:bg-slate-800 focus:text-white"
                  />
                }
              >
                <User className="size-4" aria-hidden />
                {t("nav.profile")}
              </DropdownMenuItem>
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings?tab=whatsapp"
                    onClick={onClose}
                    className="text-slate-200 focus:bg-slate-800 focus:text-white"
                  />
                }
              >
                <Settings className="size-4" aria-hidden />
                {t("nav.settings")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-slate-800" />
              <DropdownMenuItem
                onClick={signOut}
                className="text-slate-200 focus:bg-slate-800 focus:text-white"
              >
                <LogOut className="size-4" aria-hidden />
                {t("nav.signOut")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      <HelpDialog />
    </>
  );
}
