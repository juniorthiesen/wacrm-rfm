"use client";

import { memo, useState, useEffect, useCallback, useRef, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  Profile,
} from "@/types";
import {
  MessageSquare,
  ChevronDown,
  UserPlus,
  Check,
  Clock,
  ArrowLeft,
  RefreshCw,
  MoreVertical,
  Archive,
  Info,
  Trash2,
} from "lucide-react";
import { format, isToday, isYesterday, differenceInHours, type Locale as DateLocale } from "date-fns";
import { ptBR, enUS } from "date-fns/locale";
import { useTranslation } from "@/hooks/use-translation";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { MessageBubble } from "./message-bubble";
import { MessageActions } from "./message-actions";
import { MessageComposer } from "./message-composer";
import { TemplatePicker } from "./template-picker";
import { buildReplyPreview } from "./reply-quote";
import { formatPhone } from "@/lib/contacts/phone";
import {
  MESSAGE_PAGE_SIZE,
  cursorFromMessage,
  messageCursorOrFilter,
  splitMessagePage,
} from "@/lib/inbox/thread-pages";

/** Lean message select — only columns the bubble/thread read. */
const MESSAGE_SELECT =
  "id,conversation_id,sender_type,sender_id,content_type,content_text,media_url,template_name,message_id,status,created_at,reply_to_message_id,interactive_reply_id,template_buttons";
import { toast } from "sonner";

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

function renderTemplateBody(body: string, params: string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_, raw) => {
    const idx = Number(raw) - 1;
    return params[idx] ?? `{{${raw}}}`;
  });
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  onMessagesLoaded: (
    messages: Message[],
    meta?: { dropTempBefore?: number },
  ) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
  ) => void;
  /**
   * Fired after the open conversation is archived or deleted, so the
   * parent drops it from the list and clears the active selection.
   */
  onConversationRemoved?: (conversationId: string) => void;
  /**
   * Fired when an archive is undone, so the parent can fetch the row
   * back into the paginated list by id (a first-page resync might
   * not reach a deeper-page row). Falls back to onRefresh.
   */
  onConversationRestored?: (conversationId: string) => void;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /** Opens the contact details sheet (mobile/tablet, F18). */
  onShowContact?: () => void;
}

function formatDateSeparator(dateStr: string, t: (k: string) => string, dateLocale: unknown, locale: string): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("inbox.today");
  if (isYesterday(date)) return t("inbox.yesterday");
  const formatPattern = locale === "pt-BR" ? "d 'de' MMMM 'de' yyyy" : "MMMM d, yyyy";
  return format(date, formatPattern, { locale: dateLocale as DateLocale });
}

function groupMessagesByDate(messages: Message[]) {
  const groups: { date: string; messages: Message[] }[] = [];
  let currentDate = "";

  for (const msg of messages) {
    const day = format(new Date(msg.created_at), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: msg.created_at, messages: [msg] });
    } else {
      groups[groups.length - 1].messages.push(msg);
    }
  }

  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-slate-400" },
];

/**
 * WhatsApp-style doodle background applied to the chat area (both the
 * active thread and the empty state). The SVG tile lives at
 * `/public/inbox-doodle.svg`; the slate-950 colour sits underneath so
 * the doodles read as a subtle pattern rather than a stark grid.
 *
 * Defined once at module scope so the two render paths can't drift —
 * if we ever switch the asset, both spots update together.
 */
const DOODLE_BG_CLASSES =
  "bg-slate-950 bg-[url('/inbox-doodle.svg')] bg-repeat";


interface ThreadMessageProps {
  message: Message;
  /** Quoted parent when it is inside the loaded window. */
  parentMessage: Message | null;
  parentAuthorLabel: string;
  reactions?: MessageReaction[];
  currentUserId?: string;
  onReply: (message: Message) => void;
  onReact: (messageId: string, emoji: string) => void;
  onTeach: (message: Message) => Promise<void>;
}

/**
 * One memoised thread row (actions toolbar + bubble). All callbacks
 * are stable and message objects keep identity across merges, so a
 * realtime arrival re-renders only the new/changed rows instead of
 * the whole loaded window.
 */
const ThreadMessage = memo(function ThreadMessage({
  message,
  parentMessage,
  parentAuthorLabel,
  reactions,
  currentUserId,
  onReply,
  onReact,
  onTeach,
}: ThreadMessageProps) {
  const reply = useMemo(
    () =>
      parentMessage
        ? {
            authorLabel: parentAuthorLabel,
            preview: buildReplyPreview(parentMessage),
          }
        : null,
    [parentMessage, parentAuthorLabel],
  );

  const handleReply = useCallback(() => onReply(message), [onReply, message]);
  const handleReact = useCallback(
    (emoji: string) => {
      if (emoji) onReact(message.id, emoji);
    },
    [onReact, message.id],
  );
  const handlePillToggle = useCallback(
    (emoji: string) => {
      const own = reactions?.find(
        (r) => r.actor_type === "agent" && r.actor_id === currentUserId,
      );
      onReact(message.id, own?.emoji === emoji ? "" : emoji);
    },
    [reactions, currentUserId, onReact, message.id],
  );
  const canTeach =
    message.sender_type === "agent" || message.sender_type === "bot";
  const handleTeach = useCallback(() => onTeach(message), [onTeach, message]);

  return (
    <MessageActions
      message={message}
      onReply={handleReply}
      onReact={handleReact}
      onTeach={canTeach ? handleTeach : undefined}
    >
      <MessageBubble
        message={message}
        reply={reply}
        reactions={reactions}
        currentUserId={currentUserId}
        onToggleReaction={handlePillToggle}
      />
    </MessageActions>
  );
});

export const MessageThread = memo(function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onAssignChange,
  onConversationRemoved,
  onConversationRestored,
  onBack,
  resyncToken = 0,
  onRefresh,
  onShowContact,
}: MessageThreadProps) {
  const { locale, t } = useTranslation();
  const dateLocale = locale === "pt-BR" ? ptBR : enUS;
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [threadRetry, setThreadRetry] = useState(0);
  // Keyed by conversationId so switching threads never shows the
  // previous thread's reactions / hasOlder / session seed, without
  // reset effects.
  const [reactionsState, setReactionsState] = useState<{
    conversationId: string | null;
    rows: MessageReaction[];
  }>({ conversationId: null, rows: [] });
  const [hasOlderState, setHasOlderState] = useState<{
    conversationId: string | null;
    value: boolean;
  }>({ conversationId: null, value: false });
  const [fetchErrorState, setFetchErrorState] = useState<{
    conversationId: string | null;
    message: string;
  } | null>(null);
  // Latest customer message from a dedicated 1-row query: with only
  // the latest ~100 messages loaded, the 24h session timer and AI
  // suggest must not depend on the loaded window.
  const [lastCustomerSeed, setLastCustomerSeed] = useState<{
    conversationId: string;
    createdAt: string;
    text: string | null;
  } | null>(null);
  const nearBottomRef = useRef(true);
  const pendingPrependRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);

  // Profiles are bounded by RLS to rows the current user is allowed to
  // see — today that's just the current user, but the dropdown keeps the
  // shape ready for shared-team workspaces without a refactor.
  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("*")
      .order("full_name")
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error("Failed to fetch profiles:", error);
          return;
        }
        setProfiles((data as Profile[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const conversationIdForSeed = conversation?.id;
  const seed =
    lastCustomerSeed && lastCustomerSeed.conversationId === conversationIdForSeed
      ? lastCustomerSeed
      : null;

  // Latest customer message: max of the loaded window and the
  // dedicated seed query (the window is only the latest ~100).
  const lastCustomerInfo = useMemo(() => {
    let latest: { createdAt: string; text: string | null } | null = seed
      ? { createdAt: seed.createdAt, text: seed.text }
      : null;
    let latestText: { createdAt: string; text: string } | null =
      seed?.text ? { createdAt: seed.createdAt, text: seed.text } : null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.sender_type !== "customer") continue;
      if (!latest || m.created_at > latest.createdAt) {
        latest = { createdAt: m.created_at, text: m.content_text ?? null };
      }
      if (m.content_text?.trim()) {
        if (!latestText || m.created_at > latestText.createdAt) {
          latestText = { createdAt: m.created_at, text: m.content_text };
        }
        break;
      }
    }
    return { latest, latestText: latestText?.text ?? null };
  }, [messages, seed]);

  const lastInboundText = lastCustomerInfo.latestText;

  // 24-hour session timer
  const sessionInfo = useMemo(() => {
    if (!messages.length && !seed) return { expired: false, remaining: "" };
    const lastCustomer = lastCustomerInfo.latest;
    if (!lastCustomer) return { expired: true, remaining: t("inbox.noCustomerMessages") };

    const hoursSince = differenceInHours(new Date(), new Date(lastCustomer.createdAt));
    const expired = hoursSince >= 24;

    if (expired) {
      return { expired: true, remaining: t("inbox.expired") };
    }

    const hoursLeft = 24 - hoursSince;
    const remaining =
      hoursLeft >= 1
        ? t("inbox.remainingHours").replace("{hours}", String(Math.floor(hoursLeft)))
        : t("inbox.remainingMinutes").replace("{minutes}", String(Math.floor(hoursLeft * 60)));

    return { expired, remaining };
  }, [messages.length, seed, lastCustomerInfo, t]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
  });

  const conversationId = conversation?.id;
  const hasUnread = (conversation?.unread_count ?? 0) > 0;

  const conversationIdRef = useRef<string | undefined>(conversationId);
  const messagesRef = useRef<Message[]>(messages);
  const contactIdRef = useRef<string | null>(contact?.id ?? null);
  const userIdRef = useRef<string | undefined>(user?.id);
  useEffect(() => {
    conversationIdRef.current = conversationId;
    messagesRef.current = messages;
    contactIdRef.current = contact?.id ?? null;
    userIdRef.current = user?.id;
  });

  const reactions = useMemo(
    () =>
      reactionsState.conversationId === conversationId
        ? reactionsState.rows
        : [],
    [reactionsState, conversationId],
  );
  const hasOlder =
    hasOlderState.conversationId === conversationId && hasOlderState.value;
  const fetchError =
    fetchErrorState && fetchErrorState.conversationId === conversationId
      ? fetchErrorState.message
      : null;

  const setReactions = useCallback(
    (
      updater:
        | MessageReaction[]
        | ((prev: MessageReaction[]) => MessageReaction[]),
    ) => {
      setReactionsState((prevState) => {
        const prevRows =
          prevState.conversationId === conversationIdRef.current
            ? prevState.rows
            : [];
        const rows =
          typeof updater === "function" ? updater(prevRows) : updater;
        return {
          conversationId: conversationIdRef.current ?? null,
          rows,
        };
      });
    },
    [],
  );

  // Reactions for a batch of message ids (initial page, older page,
  // resync). Scoped to the loaded window instead of the whole
  // conversation history; optimistic temp rows survive the merge.
  const fetchReactionsFor = useCallback(
    async (messageIds: string[], forConversationId: string) => {
      if (messageIds.length === 0) return;
      const supabase = createClient();
      const { data, error } = await supabase
        .from("message_reactions")
        .select(
          "id,message_id,conversation_id,actor_type,actor_id,emoji,created_at",
        )
        .in("message_id", messageIds);
      if (error) {
        console.error("Failed to fetch reactions:", error);
        return;
      }
      if (conversationIdRef.current !== forConversationId) return;
      const idSet = new Set(messageIds);
      const fetched = (data as MessageReaction[]) ?? [];
      setReactions((prev) => [
        ...prev.filter(
          (r) => r.id.startsWith("temp-") || !idSet.has(r.message_id),
        ),
        ...fetched,
      ]);
    },
    [setReactions],
  );

  // Fetch the LATEST page of messages whenever the selected
  // conversation changes (and on resync). The old ascending select
  // was silently capped by PostgREST at the OLDEST 1000 messages, so
  // long threads never showed their end. Older pages load on demand
  // via loadOlder's keyset cursor. Resync merges the latest page
  // into the loaded window instead of replacing it, so pages the
  // operator already loaded (and their scroll position) survive.
  useEffect(() => {
    if (!conversationId) return;

    const supabase = createClient();
    let cancelled = false;
    const fetchStart = Date.now();

    (async () => {
      // Skeleton only when there is nothing to show; a resync over a
      // loaded thread must not blank it.
      if (messagesRef.current.length === 0) setLoading(true);

      const { data, error } = await supabase
        .from("messages")
        .select(MESSAGE_SELECT)
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE + 1);

      if (cancelled) return;

      if (error) {
        console.error("Failed to fetch messages:", error);
        setFetchErrorState({
          conversationId,
          message: "Não foi possível carregar as mensagens.",
        });
      } else {
        setFetchErrorState(null);
        const { messages: page, hasOlder: older } = splitMessagePage(
          (data ?? []) as Message[],
        );
        // Only trust this page's hasOlder when it reaches back to
        // (or past) the oldest loaded message; on a resync over
        // already-loaded older pages, keep the deeper answer.
        const oldestLoaded = messagesRef.current.find(
          (m) => !m.id.startsWith("temp-"),
        );
        if (
          page.length === 0 ||
          !oldestLoaded ||
          page[0].created_at <= oldestLoaded.created_at
        ) {
          setHasOlderState({ conversationId, value: older });
        }
        onMessagesLoadedRef.current(page, { dropTempBefore: fetchStart });
        void fetchReactionsFor(
          page.map((m) => m.id),
          conversationId,
        );
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` forces a latest-page merge after a long absence /
    // reconnect / manual refresh; `threadRetry` is the error retry.
  }, [conversationId, resyncToken, threadRetry, fetchReactionsFor]);

  // Latest-customer-message seed for the session timer / AI suggest
  // (1 row, independent of the loaded window).
  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("messages")
      .select("created_at,content_text")
      .eq("conversation_id", conversationId)
      .eq("sender_type", "customer")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled || error || !data) return;
        setLastCustomerSeed({
          conversationId,
          createdAt: data.created_at as string,
          text: (data.content_text as string | null) ?? null,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  /** Load the page before the oldest loaded message (keyset cursor). */
  const loadOlder = useCallback(async () => {
    if (!conversationId || loadingOlder) return;
    const oldest = messagesRef.current.find(
      (m) => !m.id.startsWith("temp-"),
    );
    if (!oldest) return;
    const cursorOr = messageCursorOrFilter(cursorFromMessage(oldest));
    if (!cursorOr) return;

    setLoadingOlder(true);
    // Remember scroll geometry so the prepend does not move the
    // content under the operator's eyes (restored in the scroll
    // effect after the new page renders).
    const el = scrollRef.current;
    if (el) {
      pendingPrependRef.current = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
      };
    }
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("messages")
        .select(MESSAGE_SELECT)
        .eq("conversation_id", conversationId)
        .or(cursorOr)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE + 1);
      if (conversationIdRef.current !== conversationId) return;
      if (error) {
        console.error("Failed to fetch older messages:", error);
        toast.error("Não foi possível carregar mensagens anteriores.");
        pendingPrependRef.current = null;
        return;
      }
      const { messages: page, hasOlder: older } = splitMessagePage(
        (data ?? []) as Message[],
      );
      setHasOlderState({ conversationId, value: older });
      if (page.length === 0) {
        pendingPrependRef.current = null;
        return;
      }
      onMessagesLoadedRef.current(page);
      void fetchReactionsFor(
        page.map((m) => m.id),
        conversationId,
      );
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, loadingOlder, fetchReactionsFor]);

  // Reactions realtime subscription per conversation. Subscribing here
  // (not at the page level) keeps the channel scoped to the visible
  // conversation and avoids cross-conversation chatter on a busy inbox.
  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`reactions:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id)) return prev;
            // Swap any matching optimistic temp row for the real one so
            // the pill doesn't double up after a successful POST.
            const tempIdx = prev.findIndex(
              (r) =>
                r.id.startsWith("temp-") &&
                r.message_id === row.message_id &&
                r.actor_type === row.actor_type &&
                r.actor_id === row.actor_id,
            );
            if (tempIdx >= 0) {
              const copy = prev.slice();
              copy[tempIdx] = row;
              return copy;
            }
            return [...prev, row];
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const old = payload.old as Partial<MessageReaction>;
          if (!old?.id) return;
          setReactions((prev) => prev.filter((r) => r.id !== old.id));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId, setReactions]);

  // Clear any in-progress reply draft when the active conversation changes —
  // a quote pulled from conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
  }, [conversationId]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Guarding on hasUnread prevents the eq-update loop: once unread_count
  // is 0 the condition is false, so no further UPDATE is issued.
  useEffect(() => {
    if (!conversationId || !hasUnread) return;
    const supabase = createClient();
    supabase
      .from("conversations")
      .update({ unread_count: 0 })
      .eq("id", conversationId)
      .then(({ error }) => {
        if (error) console.error("Failed to reset unread_count:", error);
      });
  }, [conversationId, hasUnread]);

  // Scroll policy: open at the bottom; follow new messages only when
  // already near the bottom (or when we just sent one); restore the
  // exact position after prepending an older page. The old
  // always-scroll-to-bottom yanked the operator out of history on
  // every realtime arrival.
  const prevMessagesRef = useRef<{
    conversationId?: string;
    length: number;
    firstId?: string;
  }>({ length: 0 });
  useEffect(() => {
    const el = scrollRef.current;
    const prev = prevMessagesRef.current;
    const firstId = messages[0]?.id;
    prevMessagesRef.current = {
      conversationId,
      length: messages.length,
      firstId,
    };
    if (!el || messages.length === 0) return;
    if (pendingPrependRef.current) {
      const { scrollHeight, scrollTop } = pendingPrependRef.current;
      pendingPrependRef.current = null;
      el.scrollTop = scrollTop + (el.scrollHeight - scrollHeight);
      return;
    }
    const last = messages[messages.length - 1];
    const isNewConversation = prev.conversationId !== conversationId;
    const appended =
      prev.length > 0 &&
      messages.length > prev.length &&
      prev.firstId === firstId;
    if (
      isNewConversation ||
      prev.length === 0 ||
      nearBottomRef.current ||
      (appended && last.id.startsWith("temp-"))
    ) {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
    }
  }, [messages, conversationId]);

  const handleThreadScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);

  const handleSendMedia = useCallback(
    async (file: File, caption?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;
      const objectUrl = URL.createObjectURL(file);
      const mime = file.type;
      const mediaType: "image" | "audio" | "video" | "document" = mime.startsWith("image/")
        ? "image"
        : mime.startsWith("audio/")
          ? "audio"
          : mime.startsWith("video/")
            ? "video"
            : "document";

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: mediaType,
        content_text: caption ?? undefined,
        media_url: objectUrl,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const form = new FormData();
        form.append("file", file);
        const uploadRes = await fetch("/api/whatsapp/media/upload", {
          method: "POST",
          body: form,
        });
        const uploadData = await uploadRes.json().catch(() => ({}));
        if (!uploadRes.ok) {
          throw new Error(uploadData?.error ?? `Upload falhou: HTTP ${uploadRes.status}`);
        }
        const { media_id } = uploadData as { media_id: string };

        const sendRes = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: mediaType,
            media_id,
            content_text: caption || undefined,
            filename: mediaType === "document" ? file.name : undefined,
          }),
        });
        const sendData = await sendRes.json().catch(() => ({}));
        if (!sendRes.ok) {
          throw new Error(sendData?.error ?? `Envio falhou: HTTP ${sendRes.status}`);
        }

        onUpdateMessage(tempId, {
          status: "sent",
          media_url: `/api/whatsapp/media/${media_id}`,
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`Falha ao enviar mídia: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t],
  );

  const handleSend = useCallback(
    async (text: string, replyToId?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "text",
        content_text: text,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            reply_to_message_id: replyToId,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          toast.error(`${t("inbox.failedToSend")} ${reason}`);
          // Mark the optimistic bubble as failed so the user sees what happened
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending".
        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`${t("inbox.failedToSend")} ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t]
  );

  const applyStatus = useCallback(
    async (conversationId: string, status: ConversationStatus) => {
      const supabase = createClient();
      const { error } = await supabase
        .from("conversations")
        .update({ status })
        .eq("id", conversationId);
      if (error) return false;
      onStatusChange(conversationId, status);
      return true;
    },
    [onStatusChange],
  );

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation || status === conversation.status) return;
      const previous = conversation.status;
      const ok = await applyStatus(conversation.id, status);
      if (!ok) return;
      const label =
        status === "closed"
          ? "Conversa fechada"
          : status === "pending"
            ? "Conversa marcada como pendente"
            : "Conversa reaberta";
      toast.success(label, {
        action: {
          label: "Desfazer",
          onClick: () => void applyStatus(conversation.id, previous),
        },
      });
    },
    [conversation, applyStatus],
  );

  const handleArchive = useCallback(async () => {
    if (!conversation) return;
    const supabase = createClient();
    const { error } = await supabase
      .from("conversations")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", conversation.id);
    if (error) {
      toast.error(t("inbox.archiveFailed"));
      return;
    }
    const archivedId = conversation.id;
    toast.success(t("inbox.archived"), {
      action: {
        label: "Desfazer",
        onClick: () => {
          void (async () => {
            const undoClient = createClient();
            await undoClient
              .from("conversations")
              .update({ archived_at: null })
              .eq("id", archivedId);
            // Parent dropped it from the loaded list window; fetch
            // it back by id (a first-page resync might not reach a
            // deeper-page row).
            if (onConversationRestored) {
              onConversationRestored(archivedId);
            } else {
              onRefresh?.();
            }
          })();
        },
      },
    });
    onConversationRemoved?.(conversation.id);
  }, [conversation, onConversationRemoved, onConversationRestored, onRefresh, t]);

  const handleDelete = useCallback(async () => {
    if (!conversation) return;
    const supabase = createClient();
    // Hard delete — messages cascade via FK. The webhook would recreate
    // the thread if this contact writes again, which is fine for the
    // spam/test threads this targets.
    const { error } = await supabase
      .from("conversations")
      .delete()
      .eq("id", conversation.id);
    if (error) {
      toast.error(t("inbox.deleteFailed"));
      return;
    }
    setConfirmingDelete(false);
    toast.success(t("inbox.deleted"));
    onConversationRemoved?.(conversation.id);
  }, [conversation, onConversationRemoved, t]);

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (template: MessageTemplate, params: string[]) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, params);
      const tempId = `temp-${Date.now()}`;

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "template",
        content_text: renderedBody,
        template_name: template.name,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            template_params: params,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          toast.error(`${t("inbox.failedToSend")} ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`${t("inbox.failedToSend")} ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t],
  );

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  const contactDisplayName = contact?.name || contact?.phone || t("inbox.customerLabel");

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? t("inbox.youLabel") : contactDisplayName;
    },
    [contactDisplayName, t],
  );

  const handleStartReply = useCallback(
    (msg: Message) => {
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg),
      });
    },
    [authorLabelFor],
  );

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!userIdRef.current || !conversationIdRef.current) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error(t("inbox.waitSending"));
        return;
      }

      const convId = conversationIdRef.current;
      const userId = userIdRef.current;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        const own = prev.find(
          (r) =>
            r.message_id === messageId &&
            r.actor_type === "agent" &&
            r.actor_id === userId,
        );
        if (emoji === "") return own ? prev.filter((r) => r !== own) : prev;
        if (own) return prev.map((r) => (r === own ? { ...own, emoji } : r));
        return [
          ...prev,
          {
            id: `temp-${Date.now()}`,
            message_id: messageId,
            conversation_id: convId,
            actor_type: "agent",
            actor_id: userId,
            emoji,
            created_at: new Date().toISOString(),
          },
        ];
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(`${t("inbox.reactionFailed")} ${reason}`);
        setReactions(snapshot);
      }
    },
    [t, setReactions],
  );

  const handleReact = useCallback(
    (messageId: string, emoji: string) => {
      void postReaction(messageId, emoji);
    },
    [postReaction],
  );

  // "Teach AI" for an agent/bot reply: find the most recent customer
  // message before it in the loaded window and enqueue the pair.
  const handleTeach = useCallback(
    async (msg: Message) => {
      const loaded = messagesRef.current;
      const idx = loaded.findIndex((m) => m.id === msg.id);
      if (idx < 0) return;
      let q: string | null = null;
      for (let i = idx - 1; i >= 0; i--) {
        const candidate = loaded[i];
        if (
          candidate.sender_type === "customer" &&
          candidate.content_text?.trim()
        ) {
          q = candidate.content_text;
          break;
        }
      }
      if (!q) {
        toast.error(t("inbox.aiLearn.noCustomerMsg"));
        return;
      }
      const answer = msg.content_text?.trim();
      if (!answer) {
        toast.error(t("inbox.aiLearn.noAgentText"));
        return;
      }
      try {
        const resp = await fetch("/api/ai/learning-queue/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customer_question: q,
            human_reply: answer,
            contact_id: contactIdRef.current,
          }),
        });
        const data = await resp.json();
        if (resp.status === 409) {
          toast.error(t("inbox.aiLearn.notConfigured"));
          return;
        }
        if (!resp.ok) {
          toast.error(data.error ?? t("common.error"));
          return;
        }
        if (data.enqueued) {
          toast.success(t("inbox.aiLearn.enqueued"));
        } else {
          toast.info(t("inbox.aiLearn.skipped"));
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : t("common.error"));
      }
    },
    [t],
  );

  const handleClearReply = useCallback(() => setReplyTo(null), []);

  const handleAssignChange = useCallback(
    async (agentId: string | null) => {
      if (!conversation) return;

      const supabase = createClient();
      const { error } = await supabase
        .from("conversations")
        .update({ assigned_agent_id: agentId })
        .eq("id", conversation.id);

      if (error) {
        console.error("Failed to update assignment:", error);
        toast.error(t("inbox.assignmentFailed"));
        return;
      }

      const previousAgentId = conversation.assigned_agent_id ?? null;
      onAssignChange(conversation.id, agentId);
      toast.success(agentId ? "Conversa atribuída" : "Atribuição removida", {
        action: {
          label: "Desfazer",
          onClick: () => {
            void (async () => {
              const undoClient = createClient();
              const { error: undoError } = await undoClient
                .from("conversations")
                .update({ assigned_agent_id: previousAgentId })
                .eq("id", conversation.id);
              if (!undoError) {
                onAssignChange(conversation.id, previousAgentId);
              }
            })();
          },
        },
      });
    },
    [conversation, onAssignChange, t],
  );

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", DOODLE_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-800">
          <MessageSquare className="h-8 w-8 text-slate-600" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-slate-300">
          {t("inbox.noSelectedChat")}
        </h3>
        <p className="mt-1 max-w-sm px-4 text-center text-xs text-slate-500">
          {t("inbox.chooseConvToStart")}
        </p>
        <dl className="mt-6 space-y-2 text-xs text-slate-500">
          {[
            ["j / k", "navegar entre conversas"],
            ["/", "respostas rápidas no campo de mensagem"],
            ["Enter", "enviar mensagem"],
          ].map(([keys, label]) => (
            <div key={keys} className="flex items-center gap-3">
              <dt>
                <kbd className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 font-sans text-xs font-medium text-slate-300">
                  {keys}
                </kbd>
              </dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  const getStatusLabel = (val: ConversationStatus) => {
    switch (val) {
      case "open": return t("inbox.open");
      case "pending": return t("inbox.pending");
      case "closed": return t("inbox.closed");
    }
  };

  const displayName =
    contact.name || formatPhone(contact.phone) || contact.email || "?";
  const messageGroups = groupMessagesByDate(messages);
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = profiles.find((p) => p.user_id === assignedAgentId);
  const assignLabel = assignedAgentId
    ? (currentAssignee?.full_name ?? t("inbox.assignedLabel"))
    : t("inbox.assignLabel");

  return (
    <div className={cn("flex flex-1 flex-col", DOODLE_BG_CLASSES)}>
      {/* Header — solid bg-slate-900 sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 py-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Voltar para a lista de conversas"
              title="Voltar"
              className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 hover:text-white lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-slate-700 text-sm font-medium text-white">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white">{displayName}</h2>
            <p className="truncate text-xs text-slate-400">
              {formatPhone(contact.phone)}
            </p>
          </div>
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. */}
          <Badge
            variant="outline"
            className={cn(
              "ml-1 hidden gap-1 border-slate-700 text-xs sm:inline-flex sm:ml-2",
              sessionInfo.expired ? "text-red-400" : "text-primary"
            )}
          >
            <Clock className="h-3 w-3" />
            {sessionInfo.remaining}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          {/* Manual refresh — forces a refetch of the messages + the
              conversation list (the parent bumps its resyncToken). Useful
              when realtime missed an event or the agent just wants to be
              sure nothing's stale. Only rendered when the parent wires
              up `onRefresh`. */}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={isRefreshing}
              aria-label="Atualizar conversa"
              title="Atualizar conversa"
              className={cn(
                "inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white disabled:opacity-60",
              )}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
              />
            </button>
          )}

          {/* Status dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Status da conversa: ${currentStatus ? getStatusLabel(currentStatus.value) : t("inbox.status")}. Alterar status`}
              title="Alterar status da conversa"
              className={cn(
                  "inline-flex min-h-9 items-center justify-center gap-1 rounded-md px-2.5 text-xs hover:bg-slate-800",
                  currentStatus?.color ?? "text-slate-400"
                )}>
                {currentStatus ? getStatusLabel(currentStatus.value) : t("inbox.status")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-slate-700 bg-slate-800"
            >
              {STATUS_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handleStatusChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  {getStatusLabel(opt.value)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Assign dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Atribuição: ${assignLabel}. Alterar responsável`}
              title="Alterar responsável pela conversa"
              className={cn(
                "inline-flex min-h-9 min-w-9 items-center justify-center gap-1 rounded-md px-2.5 text-xs hover:bg-slate-800",
                assignedAgentId ? "text-primary" : "text-slate-400"
              )}
            >
              <UserPlus className="h-3 w-3" />
              <span className="hidden sm:inline">{assignLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-slate-700 bg-slate-800"
            >
              {profiles.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-slate-500">
                  {t("inbox.noTeammates")}
                </DropdownMenuItem>
              ) : (
                profiles.map((p) => {
                  const isSelected = p.user_id === assignedAgentId;
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => handleAssignChange(p.user_id)}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-slate-300"
                      )}
                    >
                      <span className="flex-1">
                        {p.full_name}
                        {p.user_id === user?.id ? t("inbox.meLabel") : ""}
                      </span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedAgentId && (
                <>
                  <DropdownMenuSeparator className="bg-slate-700" />
                  <DropdownMenuItem
                    onClick={() => handleAssignChange(null)}
                    className="text-sm text-slate-400"
                  >
                    {t("inbox.unassign")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {onShowContact && (
            <button
              type="button"
              onClick={onShowContact}
              aria-label="Ver detalhes do contato"
              title="Detalhes do contato"
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
            >
              <Info className="h-4 w-4" />
            </button>
          )}

          {/* Overflow: archive / delete */}
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label="Mais ações da conversa"
              title="Mais ações da conversa"
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <MoreVertical className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="border-slate-700 bg-slate-800">
              <DropdownMenuItem
                onClick={handleArchive}
                className="text-sm text-slate-300"
              >
                <Archive className="h-3.5 w-3.5" />
                {t("inbox.archive")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-slate-700" />
              <DropdownMenuItem
                onClick={() => setConfirmingDelete(true)}
                className="text-sm text-slate-300 focus:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("inbox.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Messages Area */}
      <div
        ref={scrollRef}
        onScroll={handleThreadScroll}
        className="flex-1 overflow-y-auto px-4 py-4"
      >
        {loading && messages.length === 0 ? (
          <div className="space-y-3 py-4" aria-busy="true" aria-label="Carregando mensagens">
            {["w-1/2", "w-2/5 ml-auto", "w-3/5", "w-1/3 ml-auto"].map((w, i) => (
              <div
                key={i}
                aria-hidden
                className={`h-10 animate-pulse rounded-2xl bg-slate-800/80 ${w}`}
              />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            {fetchError ? (
              <>
                <p className="text-sm text-slate-400">{fetchError}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setThreadRetry((n) => n + 1)}
                  className="mt-3 min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  Tentar de novo
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-slate-500">{t("inbox.noMessages")}</p>
                <p className="text-xs text-slate-600">
                  {t("inbox.sendTemplateToStart")}
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {hasOlder && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void loadOlder()}
                  disabled={loadingOlder}
                  className="min-h-9 border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  {loadingOlder
                    ? "Carregando…"
                    : "Carregar mensagens anteriores"}
                </Button>
              </div>
            )}
            {messageGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="mb-4 flex items-center justify-center">
                  <span className="rounded-full bg-slate-800 px-3 py-1 text-xs font-medium text-slate-400">
                    {formatDateSeparator(group.date, t, dateLocale, locale)}
                  </span>
                </div>
                {/* Messages */}
                <div className="space-y-2">
                  {group.messages.map((msg) => {
                    const parent = msg.reply_to_message_id
                      ? (messagesById.get(msg.reply_to_message_id) ?? null)
                      : null;
                    return (
                      <ThreadMessage
                        key={msg.id}
                        message={msg}
                        parentMessage={parent}
                        parentAuthorLabel={
                          parent ? authorLabelFor(parent) : ""
                        }
                        reactions={reactionsByMessageId.get(msg.id)}
                        currentUserId={user?.id}
                        onReply={handleStartReply}
                        onReact={handleReact}
                        onTeach={handleTeach}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Composer */}
      <MessageComposer
        key={conversation.id}
        conversationId={conversation.id}
        sessionExpired={sessionInfo.expired}
        onSend={handleSend}
        onSendMedia={handleSendMedia}
        onOpenTemplates={handleOpenTemplates}
        replyTo={replyTo}
        onClearReply={handleClearReply}
        lastInboundText={lastInboundText}
        contactId={contact?.id ?? null}
      />

      <TemplatePicker
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onSelect={handleSendTemplate}
      />

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white">
              {t("inbox.deleteTitle")}
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              {t("inbox.deleteConfirm")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmingDelete(false)}
              className="border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" onClick={handleDelete}>
              <Trash2 className="size-4" />
              {t("inbox.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
});
