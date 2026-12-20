"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus } from "@/types";
import { Search, Mail, MailOpen, Megaphone, CircleDot, Clock3, CheckCircle2, SearchX, Inbox } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { ptBR, enUS } from "date-fns/locale";
import { useTranslation } from "@/hooks/use-translation";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { friendlyMessagePreview } from "@/lib/inbox/preview";
import { formatNumber } from "@/lib/format";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Flip a conversation's unread badge on/off from the list, without
   * opening the thread. The parent owns this (rather than a local DB
   * write here) because marking the currently-active conversation
   * unread also needs to deselect it — MessageThread's read-reset
   * effect would otherwise zero the badge back out immediately.
   */
  onToggleUnread: (conversation: Conversation) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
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

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  onToggleUnread,
  resyncToken = 0,
}: ConversationListProps) {
  const { locale, t } = useTranslation();
  const dateLocale = locale === "pt-BR" ? ptBR : enUS;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ConversationStatus | "all">("all");
  // Orthogonal to `filter` (status) — a broadcast blast can drop dozens of
  // template replies into "Open" at once, burying the threads that still
  // need a first read. Combines with both the status filter and search.
  const [unreadOnly, setUnreadOnly] = useState(false);
  // A broadcast blast bumps last_message_at for every recipient even
  // though nobody replied, burying real conversations under hundreds of
  // one-way campaign sends. Hidden by default; toggle reveals them.
  // Conversations manually flagged unread (see onToggleUnread) stay
  // visible regardless — that's an explicit signal to keep an eye on it.
  const [showCampaigns, setShowCampaigns] = useState(false);
  const [loading, setLoading] = useState(true);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      // Page through ALL non-archived conversations. A single select is
      // silently capped by PostgREST (1000 rows by default), which made
      // chip counts describe only the loaded slice — e.g. "Todos 77" +
      // "Campanhas 923" = exactly the 1000-row cap, with older unread
      // threads invisible to the counts and the unread filter.
      const PAGE_SIZE = 1000;
      const all: Conversation[] = [];
      let error: { message: string; details: string; hint: string; code: string } | null =
        null;
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error: pageError } = await supabase
          .from("conversations")
          .select("*, contact:contacts(*)")
          // Hide archived threads from the default list; an inbound
          // message clears archived_at (webhook) so they resurface.
          .is("archived_at", null)
          .order("last_message_at", { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (cancelled) return;
        if (pageError) {
          error = pageError;
          break;
        }
        all.push(...((data ?? []) as Conversation[]));
        if (!data || data.length < PAGE_SIZE) break;
      }

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      onConversationsLoadedRef.current(all);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Same hook/scope as the sidebar badge (non-archived, unread > 0),
  // so chip and badge can never diverge again.
  const unreadCount = useTotalUnread();

  // A conversation is "campaign noise" when the bot sent the last message
  // and nobody has flagged it back to attention (unread_count > 0 — either
  // a genuine reply that hasn't reset it yet, or a manual mark-as-unread).
  const isCampaignNoise = useCallback(
    (c: Conversation) => c.last_message_sender_type === "bot" && c.unread_count === 0,
    [],
  );

  const hiddenCampaignCount = useMemo(
    () => conversations.filter(isCampaignNoise).length,
    [conversations, isCampaignNoise],
  );

  const filtered = useMemo(() => {
    let result = conversations;

    if (filter !== "all") {
      result = result.filter((c) => c.status === filter);
    }

    if (unreadOnly) {
      result = result.filter((c) => c.unread_count > 0);
    }

    if (!showCampaigns) {
      result = result.filter((c) => !isCampaignNoise(c));
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    // Most recent activity first; conversations with no message yet
    // (null last_message_at) sink to the bottom. The initial query
    // orders this way already, but realtime updates from the parent can
    // arrive out of order, so re-sort here on every render.
    return [...result].sort((a, b) => {
      const ta = a.last_message_at ? new Date(a.last_message_at).getTime() : 0;
      const tb = b.last_message_at ? new Date(b.last_message_at).getTime() : 0;
      return tb - ta;
    });
  }, [conversations, filter, unreadOnly, showCampaigns, isCampaignNoise, search]);

  const statusCounts = useMemo(() => {
    const visible = showCampaigns
      ? conversations
      : conversations.filter((c) => !isCampaignNoise(c));
    return {
      all: visible.length,
      open: visible.filter((c) => c.status === "open").length,
      pending: visible.filter((c) => c.status === "pending").length,
      closed: visible.filter((c) => c.status === "closed").length,
    } satisfies Record<ConversationStatus | "all", number>;
  }, [conversations, showCampaigns, isCampaignNoise]);

  // j/k moves through the visible list (F26). Ignored while typing in
  // any field or when a modifier is held (Cmd+K etc. belong elsewhere).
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
      if (filtered.length === 0) return;
      e.preventDefault();
      const idx = filtered.findIndex((c) => c.id === activeConversationId);
      const next =
        e.key === "j"
          ? filtered[Math.min(idx + 1, filtered.length - 1)]
          : filtered[Math.max(idx - 1, 0)];
      if (next && next.id !== activeConversationId) onSelect(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filtered, activeConversationId, onSelect]);

  const clearFilters = useCallback(() => {
    setSearch("");
    setFilter("all");
    setUnreadOnly(false);
  }, []);

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const getFilterLabel = useCallback((val: ConversationStatus | "all") => {
    switch (val) {
      case "all": return t("inbox.all");
      case "open": return t("inbox.open");
      case "pending": return t("inbox.pending");
      case "closed": return t("inbox.closed");
    }
  }, [t]);

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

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

        {/* Status chips with counts (F9) — visible, no dropdown hunt. */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar conversas por status">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={filter === opt.value}
              onClick={() => setFilter(opt.value)}
              className={cn(
                "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs transition-colors",
                filter === opt.value
                  ? "bg-primary/15 font-medium text-primary"
                  : "text-slate-400 hover:bg-slate-800 hover:text-white",
              )}
            >
              {getFilterLabel(opt.value)}
              <span
                className={cn(
                  "flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-bold leading-none",
                  filter === opt.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-slate-700 text-slate-300",
                )}
              >
                {loading ? "…" : statusCounts[opt.value]}
              </span>
            </button>
          ))}

          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly((v) => !v)}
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
            onClick={() => setShowCampaigns((v) => !v)}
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
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading ? (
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
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center px-4 py-12 text-center">
            {conversations.length === 0 ? (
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
                  onClick={() => setSearch("")}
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
                    : `Nenhuma conversa ${getFilterLabel(filter).toLowerCase()} por aqui`}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={clearFilters}
                  className="mt-3 min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  Limpar filtros
                </Button>
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                onToggleUnread={onToggleUnread}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  onToggleUnread: (conversation: Conversation) => void;
}

function ConversationItem({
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
}
