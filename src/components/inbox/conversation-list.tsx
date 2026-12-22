"use client";

import { memo, useCallback, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus } from "@/types";
import { Search, Mail, MailOpen, Megaphone, CircleDot, Clock3, CheckCircle2, SearchX, Inbox, Loader2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { ptBR, enUS } from "date-fns/locale";
import { useTranslation } from "@/hooks/use-translation";
import { useTotalUnread } from "@/hooks/use-total-unread";
import type { ConversationCounts } from "@/hooks/use-conversation-list";
import { friendlyMessagePreview } from "@/lib/inbox/preview";
import { formatNumber } from "@/lib/format";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

/**
 * Presentational conversation list. Data, filters, keyset pagination
 * and counters live in useConversationList; this component renders
 * the loaded window (~50 rows per page, infinite scroll) and reports
 * intent up. It used to download the entire inbox and filter in the
 * browser — see lib/inbox/conversation-pages.ts.
 */
interface ConversationListProps {
  items: Conversation[];
  counts: ConversationCounts | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  onRetry: () => void;
  onLoadMore: () => void;
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  /**
   * Flip a conversation's unread badge on/off from the list, without
   * opening the thread. The parent owns this because marking the
   * currently-active conversation unread also needs to deselect it.
   */
  onToggleUnread: (conversation: Conversation) => void;
  statusFilter: ConversationStatus | "all";
  onStatusFilterChange: (status: ConversationStatus | "all") => void;
  unreadOnly: boolean;
  onToggleUnreadOnly: () => void;
  showCampaigns: boolean;
  onToggleShowCampaigns: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  onClearFilters: () => void;
}

// Status is never color-only (F10): each state has its own icon shape
// plus a PT accessible label rendered next to the dot.
const STATUS_META: Record<
  ConversationStatus,
  { dot: string; icon: typeof CircleDot; iconClass: string }
> = {
  open: { dot: "bg-primary", icon: CircleDot, iconClass: "text-primary" },
  pending: { dot: "bg-amber-500", icon: Clock3, iconClass: "text-amber-400" },
  closed: { dot: "bg-slate-500", icon: CheckCircle2, iconClass: "text-slate-500" },
};

const FILTER_OPTIONS: { label: string; value: ConversationStatus | "all" }[] = [
  { label: "All", value: "all" },
  { label: "Open", value: "open" },
  { label: "Pending", value: "pending" },
  { label: "Closed", value: "closed" },
];

export const ConversationList = memo(function ConversationList({
  items,
  counts,
  loading,
  loadingMore,
  hasMore,
  error,
  onRetry,
  onLoadMore,
  activeConversationId,
  onSelect,
  onToggleUnread,
  statusFilter,
  onStatusFilterChange,
  unreadOnly,
  onToggleUnreadOnly,
  showCampaigns,
  onToggleShowCampaigns,
  search,
  onSearchChange,
  onClearFilters,
}: ConversationListProps) {
  const { t } = useTranslation();
  // Same single source as the sidebar badge (TotalUnreadProvider),
  // so chip and badge can never diverge.
  const unreadCount = useTotalUnread();
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Infinite scroll: fetch the next keyset page as the sentinel
  // approaches. The explicit "Carregar mais" button below is the
  // accessible fallback (and covers IO-less environments).
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    // Never auto-retry after a failed page fetch: the sentinel stays
    // intersecting and would hammer the API. The footer button is
    // the manual retry path.
    if (!sentinel || !root || !hasMore || error) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore();
      },
      { root, rootMargin: "400px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore, items.length, error]);

  // j/k moves through the loaded window (F26). Ignored while typing
  // in any field or when a modifier is held. Reaching the end of the
  // loaded window pulls the next page in.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "j" && e.key !== "k") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (items.length === 0) return;
      e.preventDefault();
      const idx = items.findIndex((c) => c.id === activeConversationId);
      if (e.key === "j" && idx === items.length - 1 && hasMore) {
        onLoadMore();
        return;
      }
      const next =
        e.key === "j"
          ? items[Math.min(idx + 1, items.length - 1)]
          : items[Math.max(idx - 1, 0)];
      if (next && next.id !== activeConversationId) onSelect(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, activeConversationId, onSelect, hasMore, onLoadMore]);

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onSearchChange(e.target.value);
    },
    [onSearchChange],
  );

  const getFilterLabel = useCallback(
    (val: ConversationStatus | "all") => {
      switch (val) {
        case "all": return t("inbox.all");
        case "open": return t("inbox.open");
        case "pending": return t("inbox.pending");
        case "closed": return t("inbox.closed");
      }
    },
    [t],
  );

  const hiddenCampaignCount = counts?.hiddenCampaigns ?? 0;
  const trulyEmpty =
    counts !== null &&
    counts.all === 0 &&
    counts.hiddenCampaigns === 0 &&
    !search.trim() &&
    statusFilter === "all" &&
    !unreadOnly;

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-slate-800 bg-slate-900 lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-slate-800 p-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <Input
            value={search}
            onChange={handleSearchChange}
            placeholder={t("inbox.searchPlaceholder")}
            aria-label={t("inbox.searchPlaceholder")}
            className="border-slate-700 bg-slate-800 pl-9 text-sm text-white placeholder-slate-500 focus:border-primary/50"
          />
        </div>

        {/* Status chips with server counts (F9) — visible, no dropdown hunt. */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar conversas por status">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={statusFilter === opt.value}
              onClick={() => onStatusFilterChange(opt.value)}
              className={cn(
                "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs transition-colors",
                statusFilter === opt.value
                  ? "bg-primary/15 font-medium text-primary"
                  : "text-slate-400 hover:bg-slate-800 hover:text-white",
              )}
            >
              {getFilterLabel(opt.value)}
              <span
                className={cn(
                  "flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-bold leading-none",
                  statusFilter === opt.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-slate-700 text-slate-300",
                )}
              >
                {counts === null ? "…" : formatNumber(counts[opt.value])}
              </span>
            </button>
          ))}

          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={onToggleUnreadOnly}
            className={cn(
              "inline-flex min-h-9 items-center justify-center gap-1 rounded-full px-2.5 text-xs transition-colors",
              unreadOnly
                ? "bg-primary/15 text-primary"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            )}
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            {t("inbox.unreadOnly")}
            {unreadCount > 0 && (
              <span
                className={cn(
                  "flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-bold leading-none",
                  unreadOnly
                    ? "bg-primary text-primary-foreground"
                    : "bg-slate-700 text-slate-300"
                )}
              >
                {formatNumber(unreadCount)}
              </span>
            )}
          </button>

          <button
            type="button"
            aria-pressed={showCampaigns}
            title={t("inbox.campaignsHint")}
            onClick={onToggleShowCampaigns}
            className={cn(
              "inline-flex min-h-9 items-center justify-center gap-1 rounded-full px-2.5 text-xs transition-colors",
              showCampaigns
                ? "bg-primary/15 text-primary"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            )}
          >
            <Megaphone className="h-3.5 w-3.5" aria-hidden />
            {showCampaigns
              ? t("inbox.campaigns")
              : t("inbox.campaignsHidden")}
            {!showCampaigns && hiddenCampaignCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-slate-700 px-1 text-xs font-bold leading-none text-slate-300">
                {formatNumber(hiddenCampaignCount)}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Conversation Items — native scroll with a thin custom scrollbar
          (min-h-0 lets the flex child actually shrink so overflow kicks
          in instead of the list growing past the viewport). */}
      <div
        ref={scrollRef}
        className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain"
        aria-busy={loading || loadingMore}
      >
        {loading && items.length === 0 ? (
          <div className="space-y-1 p-3" aria-busy="true" aria-label="Carregando conversas">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-start gap-3 px-1 py-2" aria-hidden>
                <div className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-slate-800" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-3 w-1/2 animate-pulse rounded bg-slate-800" />
                  <div className="h-3 w-4/5 animate-pulse rounded bg-slate-800/70" />
                </div>
              </div>
            ))}
          </div>
        ) : error && items.length === 0 ? (
          <div className="flex flex-col items-center px-4 py-12 text-center">
            <Inbox className="mb-3 h-8 w-8 text-slate-600" aria-hidden />
            <p className="text-sm font-medium text-slate-300">{error}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={onRetry}
              className="mt-3 min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              Tentar de novo
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center px-4 py-12 text-center">
            {trulyEmpty ? (
              <>
                <Inbox className="mb-3 h-8 w-8 text-slate-600" aria-hidden />
                <p className="text-sm font-medium text-slate-300">
                  Nenhuma conversa ainda
                </p>
                <p className="mt-1 max-w-[16rem] text-xs text-slate-500">
                  Quando um cliente chamar no WhatsApp conectado, a conversa
                  aparece aqui.
                </p>
              </>
            ) : search.trim() ? (
              <>
                <SearchX className="mb-3 h-8 w-8 text-slate-600" aria-hidden />
                <p className="text-sm font-medium text-slate-300">
                  Nada encontrado para “{search.trim()}”
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onSearchChange("")}
                  className="mt-3 min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  Limpar busca
                </Button>
              </>
            ) : (
              <>
                <Inbox className="mb-3 h-8 w-8 text-slate-600" aria-hidden />
                <p className="text-sm font-medium text-slate-300">
                  {unreadOnly
                    ? "Nenhuma conversa não lida neste filtro"
                    : `Nenhuma conversa ${getFilterLabel(statusFilter).toLowerCase()} por aqui`}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onClearFilters}
                  className="mt-3 min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  Limpar filtros
                </Button>
              </>
            )}
          </div>
        ) : (
          <div
            className={cn(
              "flex flex-col transition-opacity",
              loading && "opacity-60",
            )}
          >
            {items.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={onSelect}
                onToggleUnread={onToggleUnread}
              />
            ))}
            {/* Infinite-scroll sentinel + explicit fallback button. */}
            <div ref={sentinelRef} aria-hidden className="h-1" />
            {error ? (
              <div className="flex flex-col items-center gap-2 px-4 py-4 text-center">
                <p className="text-xs text-slate-400">{error}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onRetry}
                  className="min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  Tentar de novo
                </Button>
              </div>
            ) : loadingMore ? (
              <div
                className="flex items-center justify-center gap-2 px-4 py-4 text-xs text-slate-500"
                aria-label="Carregando mais conversas"
              >
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Carregando…
              </div>
            ) : hasMore ? (
              <div className="flex justify-center px-4 py-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onLoadMore}
                  className="min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  Carregar mais conversas
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
});

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  onToggleUnread: (conversation: Conversation) => void;
}

// Memoised: realtime bursts re-render the list, but only rows whose
// conversation object actually changed (identity preserved by the
// merge logic for untouched rows) re-render here.
const ConversationItem = memo(function ConversationItem({
  conversation,
  isActive,
  onSelect,
  onToggleUnread,
}: ConversationItemProps) {
  const { locale, t } = useTranslation();
  const dateLocale = locale === "pt-BR" ? ptBR : enUS;
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || "Contato sem nome";
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onSelect(conversation);
      }
    },
    [onSelect, conversation],
  );

  // Nested inside a row that's itself a button-like element — stop the
  // click from also selecting the conversation.
  const handleToggleUnreadClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onToggleUnread(conversation);
    },
    [onToggleUnread, conversation],
  );

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
        locale: dateLocale,
      })
    : "";

  const isUnread = conversation.unread_count > 0;

  return (
    // A nested <button> (the unread toggle below) inside a native <button>
    // is invalid HTML, so the row itself is a div with button semantics.
    <div
      role="button"
      tabIndex={0}
      aria-current={isActive ? "true" : undefined}
      aria-label={displayName}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        "group flex w-full cursor-pointer items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-slate-800/50",
        isActive && "border-l-2 border-primary bg-slate-800/70"
      )}
    >
      {/* Avatar */}
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-700 text-sm font-medium text-white">
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            loading="lazy"
            decoding="async"
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-white">
            {displayName}
          </span>
          <span className="shrink-0 text-xs text-slate-500">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-slate-400">
            {friendlyMessagePreview(conversation.last_message_text, locale) ||
              t("inbox.noMessages")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {isUnread && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold leading-none text-primary-foreground" aria-label={`${formatNumber(conversation.unread_count)} mensagens não lidas`}>
                {formatNumber(conversation.unread_count)}
              </span>
            )}
            <button
              type="button"
              onClick={handleToggleUnreadClick}
              className={cn(
                "flex h-9 w-9 items-center justify-center rounded-full text-slate-400 opacity-0 transition-opacity hover:text-white group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
                isUnread && "opacity-100"
              )}
              aria-label={isUnread ? t("inbox.markRead") : t("inbox.markUnread")}
              title={isUnread ? t("inbox.markRead") : t("inbox.markUnread")}
            >
              {isUnread ? (
                <MailOpen className="h-3 w-3" />
              ) : (
                <Mail className="h-3 w-3" />
              )}
            </button>
            {(() => {
              const meta = STATUS_META[conversation.status];
              const StatusIcon = meta.icon;
              const label =
                conversation.status === "open"
                  ? t("inbox.open")
                  : conversation.status === "pending"
                    ? t("inbox.pending")
                    : t("inbox.closed");
              return (
                <span
                  className="inline-flex items-center gap-1"
                  title={`Status: ${label}`}
                >
                  <StatusIcon className={cn("h-3.5 w-3.5", meta.iconClass)} aria-hidden />
                  <span className="sr-only">Status: {label}</span>
                </span>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
});
