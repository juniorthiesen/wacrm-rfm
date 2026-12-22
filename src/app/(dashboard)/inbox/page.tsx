"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useTranslation } from "@/hooks/use-translation";
import type { Conversation, Message, Contact, ConversationStatus } from "@/types";
import { useRealtime } from "@/hooks/use-realtime";
import { useConversationList } from "@/hooks/use-conversation-list";
import { ConversationList } from "@/components/inbox/conversation-list";
import { MessageThread } from "@/components/inbox/message-thread";
import { ContactSidebar } from "@/components/inbox/contact-sidebar";
import { fetchConversationById } from "@/lib/inbox/conversation-queries";
import type { ConversationListUpdate } from "@/lib/inbox/conversation-pages";
import { mergeMessages } from "@/lib/inbox/thread-pages";
import {
  createCoalescer,
  type Coalescer,
  shouldResyncAfterAway,
  RESYNC_AWAY_THRESHOLD_MS,
  RESYNC_DISCONNECT_THRESHOLD_MS,
} from "@/lib/inbox/timing";
import { WifiOff } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/** Realtime bursts are applied to the list at most every 250ms. */
const REALTIME_COALESCE_MS = 250;

export default function InboxPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useTranslation();
  /**
   * `?c=<id>` deep-link support. Used when landing here from the
   * dashboard's recent-conversations list so the right thread opens
   * automatically instead of showing the empty center panel.
   */
  const deepLinkConvId = searchParams.get("c");

  const [activeConversation, setActiveConversation] =
    useState<Conversation | null>(null);
  const [activeContact, setActiveContact] = useState<Contact | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [whatsappConnected, setWhatsappConnected] = useState<boolean | null>(
    null
  );
  /**
   * Bumped when children should resync from the DB — a safety net
   * against missed realtime events. Now only bumped after a LONG
   * absence (tab hidden ≥2min), a real disconnect, or the manual
   * refresh button; short tab switches keep the socket alive and
   * refetching was pure waste. The resync itself is a first-page /
   * latest-page merge, never a full inbox download.
   */
  const [resyncToken, setResyncToken] = useState(0);
  const [contactSheetOpen, setContactSheetOpen] = useState(false);
  // Screen-reader announcement for realtime arrivals (F30).
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const activeConversationId = activeConversation?.id ?? null;
  const list = useConversationList({ activeConversationId, resyncToken });
  const {
    items: conversations,
    firstLoadDone,
    applyUpdatesNow,
    patchItem,
    removeItem,
    injectItem,
    clearPinnedExcept,
  } = list;

  // Synchronous mirrors for stable callbacks / realtime handlers.
  const activeIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<Conversation[]>([]);
  useEffect(() => {
    activeIdRef.current = activeConversationId;
  }, [activeConversationId]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  // Fire the deep-link auto-select exactly once per URL — subsequent
  // list refreshes (realtime, manual refetch) must not snap the user
  // back to the deep-linked conversation if they've already clicked
  // elsewhere.
  const autoSelectedForDeepLinkRef = useRef<string | null>(null);

  // Check WhatsApp connection status on mount
  useEffect(() => {
    const checkConnection = async () => {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;

      if (!user) return;

      // Table is `whatsapp_config` (singular) — the previous "whatsapp_configs"
      // query always returned no rows, so the banner always showed "not connected".
      const { data } = await supabase
        .from("whatsapp_config")
        .select("status")
        .eq("user_id", user.id)
        .maybeSingle();

      setWhatsappConnected(data?.status === "connected");
    };

    checkConnection();
  }, []);

  // -- realtime, coalesced ---------------------------------------------------
  //
  // Conversation-row events and message-preview patches are buffered
  // for 250ms and applied to the list as ONE merge, so a broadcast
  // blast re-renders the list a few times per second instead of once
  // per event. Messages for the OPEN thread still land immediately —
  // chat latency is user-visible, list ordering is not.

  const listCoalescerRef = useRef<Coalescer<ConversationListUpdate> | null>(
    null,
  );
  const pushListUpdate = useCallback(
    (update: ConversationListUpdate) => {
      if (listCoalescerRef.current === null) {
        listCoalescerRef.current = createCoalescer<ConversationListUpdate>(
          (updates) => {
            applyUpdatesNow(updates);
            // Keep the open conversation's own fields (status,
            // assignee, unread for the thread's read-reset effect)
            // in sync from the freshest row in the batch.
            const activeId = activeIdRef.current;
            if (!activeId) return;
            for (let i = updates.length - 1; i >= 0; i--) {
              const batchUpdate = updates[i];
              if (
                batchUpdate.kind === "row" &&
                batchUpdate.row.id === activeId
              ) {
                const row = batchUpdate.row;
                setActiveConversation((prev) =>
                  prev && prev.id === row.id ? { ...prev, ...row } : prev,
                );
                break;
              }
            }
          },
          REALTIME_COALESCE_MS,
        );
      }
      listCoalescerRef.current.push(update);
    },
    [applyUpdatesNow],
  );
  useEffect(() => {
    return () => listCoalescerRef.current?.cancel();
  }, []);

  const handleMessageEvent = useCallback(
    (event: { eventType: string; new: Message; old: Partial<Message> }) => {
      const newMsg = event.new;

      if (event.eventType === "INSERT") {
        if (newMsg.sender_type === "customer") {
          const preview = (newMsg.content_text ?? "").trim().slice(0, 80);
          setLiveAnnouncement(
            preview
              ? `Nova mensagem recebida: ${preview}`
              : "Nova mensagem recebida",
          );
        }
        // Add to messages if it belongs to active conversation
        if (newMsg.conversation_id === activeIdRef.current) {
          setMessages((prev) => {
            // Avoid duplicates
            if (prev.some((m) => m.id === newMsg.id)) return prev;
            // Replace optimistic message if it exists
            const withoutOptimistic = prev.filter(
              (m) => !m.id.startsWith("temp-")
            );
            return [...withoutOptimistic, newMsg];
          });
        }

        // List preview, coalesced. Only customer messages increment
        // the local unread guess; the conversation-row UPDATE that
        // follows carries the authoritative count either way.
        pushListUpdate({
          kind: "preview",
          id: newMsg.conversation_id,
          lastMessageText: newMsg.content_text ?? "",
          lastMessageAt: newMsg.created_at,
          senderType: newMsg.sender_type,
          incrementUnread: newMsg.sender_type === "customer",
        });
      }

      if (event.eventType === "UPDATE") {
        // Update message status
        setMessages((prev) =>
          prev.map((m) => (m.id === newMsg.id ? { ...m, ...newMsg } : m))
        );
      }
    },
    [pushListUpdate]
  );

  const handleConversationEvent = useCallback(
    (event: {
      eventType: string;
      new: Conversation;
      old: Partial<Conversation>;
    }) => {
      if (event.eventType === "DELETE") {
        if (event.old.id) {
          pushListUpdate({
            kind: "delete",
            id: event.old.id,
          });
        }
        return;
      }
      // INSERT and UPDATE both arrive as a full row (no contact join);
      // the merge decides patch vs hydrate vs ignore (campaign noise
      // and deeper-page rows never hydrate).
      pushListUpdate({ kind: "row", row: event.new });
    },
    [pushListUpdate]
  );

  const { isConnected } = useRealtime({
    channelName: "inbox-realtime",
    onMessageEvent: handleMessageEvent,
    onConversationEvent: handleConversationEvent,
    enabled: true,
  });

  // -- resync policy ---------------------------------------------------------

  const bumpResync = useCallback(() => {
    setResyncToken((n) => n + 1);
  }, []);

  /**
   * Reconnect resync: only when the socket was down long enough to
   * have definitely lost events (flaps under the threshold are
   * ignored). The initial connect is covered by the mount fetches.
   */
  const wasConnectedRef = useRef(false);
  const initialConnectDoneRef = useRef(false);
  const disconnectedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (isConnected && !wasConnectedRef.current) {
      if (initialConnectDoneRef.current) {
        const downMs =
          disconnectedAtRef.current === null
            ? null
            : Date.now() - disconnectedAtRef.current;
        if (
          shouldResyncAfterAway(downMs, RESYNC_DISCONNECT_THRESHOLD_MS)
        ) {
          // External-system sync (socket reconnect), not derived
          // state: the resync token is exactly how children learn
          // the connection came back.
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setResyncToken((n) => n + 1);
        }
      } else {
        initialConnectDoneRef.current = true;
      }
      disconnectedAtRef.current = null;
    } else if (!isConnected && wasConnectedRef.current) {
      disconnectedAtRef.current = Date.now();
    }
    wasConnectedRef.current = isConnected;
  }, [isConnected]);

  /**
   * Tab visibility: resync only after ≥2min hidden. Short switches
   * keep the WebSocket (and its events) flowing, so the old
   * refetch-on-every-focus was the single biggest source of inbox
   * traffic. Background throttling over minutes is exactly the case
   * the threshold covers.
   */
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
      } else if (document.visibilityState === "visible") {
        const awayMs = hiddenAt === null ? null : Date.now() - hiddenAt;
        hiddenAt = null;
        if (shouldResyncAfterAway(awayMs, RESYNC_AWAY_THRESHOLD_MS)) {
          bumpResync();
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [bumpResync]);

  /** Manual refresh from the thread header: always resyncs. */
  const handleManualRefresh = useCallback(() => {
    bumpResync();
  }, [bumpResync]);

  // -- selection -------------------------------------------------------------

  const selectConversation = useCallback(
    (conv: Conversation) => {
      // Re-clicking the already-active conversation would clear the
      // messages array, but the fetch effect in MessageThread only
      // re-runs when conversationId changes — bail out instead.
      if (activeIdRef.current === conv.id) return;
      activeIdRef.current = conv.id;
      setActiveConversation(conv);
      setActiveContact(conv.contact ?? null);
      setMessages([]);
      // Optimistically clear the unread badge in the LIST copy only;
      // activeConversation.unread_count stays intact so MessageThread's
      // read-reset effect still fires the server UPDATE.
      if (conv.unread_count > 0) {
        patchItem(conv.id, { unread_count: 0 });
      }
      // Record the selection on the deep-link ref BEFORE changing the
      // URL, so the auto-select effect cannot fire a second time for
      // the URL we are about to write and clobber the thread.
      autoSelectedForDeepLinkRef.current = conv.id;
      clearPinnedExcept(conv.id);
      router.replace(`/inbox?c=${conv.id}`, { scroll: false });
    },
    [patchItem, clearPinnedExcept, router]
  );

  // Deep-link resolution. The conversation may not be in the loaded
  // first page (older thread, campaign noise, closed under the open
  // filter…): fetch it by id, inject it pinned into the list and
  // select it. Archived threads are not resurrected, matching the
  // old behaviour where they were simply absent from the list.
  useEffect(() => {
    if (!deepLinkConvId || !firstLoadDone) return;
    if (autoSelectedForDeepLinkRef.current === deepLinkConvId) return;
    if (activeIdRef.current === deepLinkConvId) {
      autoSelectedForDeepLinkRef.current = deepLinkConvId;
      return;
    }
    autoSelectedForDeepLinkRef.current = deepLinkConvId;

    const inList = conversationsRef.current.find(
      (c) => c.id === deepLinkConvId,
    );
    if (inList) {
      selectConversation(inList);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const fetched = await fetchConversationById(
          createClient(),
          deepLinkConvId,
        );
        if (cancelled || !fetched || fetched.archived_at) return;
        // The operator may have clicked elsewhere while we fetched.
        if (autoSelectedForDeepLinkRef.current !== deepLinkConvId) return;
        injectItem(fetched, { pin: true });
        selectConversation(fetched);
      } catch (err) {
        console.error("Failed to resolve deep-linked conversation:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deepLinkConvId, firstLoadDone, selectConversation, injectItem]);

  // Mobile "back" — deselect the conversation so the list pane comes
  // back. Also clears the ?c= param so a refresh lands on the list
  // instead of re-opening the thread the user just backed out of.
  const handleCloseConversation = useCallback(() => {
    activeIdRef.current = null;
    setActiveConversation(null);
    setActiveContact(null);
    setMessages([]);
    // Clearing the ref lets the deep-link auto-selector fire again if
    // the user later visits /inbox?c=<same-id> — desirable UX.
    autoSelectedForDeepLinkRef.current = null;
    clearPinnedExcept(null);
    router.replace("/inbox", { scroll: false });
  }, [clearPinnedExcept, router]);

  const handleMessagesLoaded = useCallback(
    (loaded: Message[], meta?: { dropTempBefore?: number }) => {
      // Union merge: latest page on open/resync, older page on
      // "carregar anteriores". Switching conversations clears the
      // array first, so this is a replace exactly when it should be.
      setMessages((prev) => mergeMessages(prev, loaded, meta));
    },
    []
  );

  const handleNewMessage = useCallback((msg: Message) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
  }, []);

  const handleUpdateMessage = useCallback(
    (id: string, updates: Partial<Message>) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === id ? { ...m, ...updates } : m))
      );
    },
    []
  );

  const handleStatusChange = useCallback(
    (conversationId: string, status: ConversationStatus) => {
      patchItem(conversationId, { status });
      if (activeIdRef.current === conversationId) {
        setActiveConversation((prev) => (prev ? { ...prev, status } : prev));
      }
    },
    [patchItem]
  );

  const handleConversationRemoved = useCallback(
    (conversationId: string) => {
      removeItem(conversationId);
      if (activeIdRef.current === conversationId) {
        activeIdRef.current = null;
        setActiveConversation(null);
        setActiveContact(null);
        setMessages([]);
      }
    },
    [removeItem],
  );

  /**
   * Archive undo: the row was dropped from the loaded window and a
   * first-page resync might not reach it (deeper page, cursor already
   * past it), so fetch it back by id and inject it. Pinned only when
   * it would not pass the current filter — injectItem + pin keeps it
   * visible either way until navigation.
   */
  const handleConversationRestored = useCallback(
    (conversationId: string) => {
      void (async () => {
        try {
          const fetched = await fetchConversationById(
            createClient(),
            conversationId,
          );
          if (fetched && !fetched.archived_at) {
            injectItem(fetched, { pin: true });
          }
        } catch (err) {
          console.error("Failed to restore conversation:", err);
        }
      })();
    },
    [injectItem],
  );

  /**
   * Manual unread toggle from the list. Marking the currently-open
   * thread unread needs a deselect first — MessageThread's
   * read-reset effect zeroes unread_count the instant it sees
   * `hasUnread` true on the active conversation.
   */
  const handleToggleUnread = useCallback(
    (conv: Conversation) => {
      const nextUnread = conv.unread_count > 0 ? 0 : 1;
      if (nextUnread > 0 && activeIdRef.current === conv.id) {
        handleCloseConversation();
      }
      patchItem(conv.id, { unread_count: nextUnread });
      const supabase = createClient();
      supabase
        .from("conversations")
        .update({ unread_count: nextUnread })
        .eq("id", conv.id)
        .then(({ error }) => {
          if (error) console.error("Failed to toggle unread_count:", error);
        });
    },
    [handleCloseConversation, patchItem],
  );

  const handleAssignChange = useCallback(
    (conversationId: string, assignedAgentId: string | null) => {
      patchItem(conversationId, {
        assigned_agent_id: assignedAgentId ?? undefined,
      });
      if (activeIdRef.current === conversationId) {
        setActiveConversation((prev) =>
          prev
            ? { ...prev, assigned_agent_id: assignedAgentId ?? undefined }
            : prev
        );
      }
    },
    [patchItem]
  );

  const handleShowContact = useCallback(() => {
    setContactSheetOpen(true);
  }, []);

  const { loadMore } = list;
  const handleLoadMore = useCallback(() => {
    void loadMore();
  }, [loadMore]);

  // On mobile (<lg) we show a SINGLE pane — either the list or the
  // thread — rather than cramming both side-by-side. Selecting a
  // conversation slides the thread in; the thread's back button pops
  // it back to the list. On lg+ both panes render side-by-side as
  // before, unchanged.
  const hasActiveConv = !!activeConversation;

  return (
    <div className="-m-4 flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden sm:-m-6">
      {/* WhatsApp connection banner — in the flex column, not absolute,
          so it pushes the panels down instead of overlapping them. */}
      {whatsappConnected === false && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2">
          <WifiOff className="h-4 w-4 text-amber-400" />
          <p className="text-xs text-amber-400">
            {t("inbox.whatsappNotConnected")}
          </p>
        </div>
      )}

      <div className="flex min-w-0 flex-1 overflow-hidden">
        {/* Left panel: Conversation list.
            Hidden on mobile when a conversation is selected so the
            thread can occupy the full width. Always visible on lg+. */}
        <div
          className={cn(
            "flex h-full min-w-0 flex-1 lg:flex-none lg:shrink-0",
            hasActiveConv ? "hidden lg:flex" : "flex",
          )}
        >
          <ConversationList
            items={list.items}
            counts={list.counts}
            loading={list.loading}
            loadingMore={list.loadingMore}
            hasMore={list.hasMore}
            error={list.error}
            onRetry={list.retry}
            onLoadMore={handleLoadMore}
            activeConversationId={activeConversationId}
            onSelect={selectConversation}
            onToggleUnread={handleToggleUnread}
            statusFilter={list.statusFilter}
            onStatusFilterChange={list.setStatusFilter}
            unreadOnly={list.unreadOnly}
            onToggleUnreadOnly={list.toggleUnreadOnly}
            showCampaigns={list.showCampaigns}
            onToggleShowCampaigns={list.toggleShowCampaigns}
            search={list.searchInput}
            onSearchChange={list.onSearchChange}
            onClearFilters={list.clearFilters}
          />
        </div>

        {/* Center panel: Message thread.
            Hidden on mobile when no conversation is selected so the
            list can occupy the full width. Always visible on lg+
            (shows its own empty-state if no thread is picked yet). */}
        <div
          className={cn(
            // min-w-0 is the V1 fix: without it the thread's min-content
            // width pushed the contact panel off the right edge.
            "flex h-full min-w-0 flex-1 lg:flex",
            hasActiveConv ? "flex" : "hidden lg:flex",
          )}
        >
          <MessageThread
            conversation={activeConversation}
            contact={activeContact}
            messages={messages}
            onMessagesLoaded={handleMessagesLoaded}
            onNewMessage={handleNewMessage}
            onUpdateMessage={handleUpdateMessage}
            onStatusChange={handleStatusChange}
            onAssignChange={handleAssignChange}
            onConversationRemoved={handleConversationRemoved}
            onConversationRestored={handleConversationRestored}
            onBack={handleCloseConversation}
            resyncToken={resyncToken}
            onRefresh={handleManualRefresh}
            onShowContact={handleShowContact}
          />
        </div>

        {/* Right panel: Contact sidebar — desktop only. */}
        <div className="hidden shrink-0 lg:block">
          <ContactSidebar contact={activeContact} />
        </div>
      </div>

      {/* Realtime announcements for assistive tech (F30) */}
      <div aria-live="polite" role="status" className="sr-only">
        {liveAnnouncement}
      </div>

      {/* Contact details on mobile/tablet (F18) — same sidebar content
          as the desktop panel, in a sheet instead of being unreachable. */}
      <Sheet open={contactSheetOpen} onOpenChange={setContactSheetOpen}>
        <SheetContent
          side="right"
          className="w-[min(22rem,92vw)] border-slate-800 bg-slate-900 p-0"
        >
          <SheetTitle className="sr-only">Detalhes do contato</SheetTitle>
          <ContactSidebar contact={activeContact} className="w-full border-l-0" />
        </SheetContent>
      </Sheet>
    </div>
  );
}
