"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Conversation, ConversationStatus } from "@/types";
import {
  appendConversationPage,
  mergeConversationUpdates,
  mergeResyncPage,
  passesConversationFilter,
  upsertConversation,
  type ConversationCursor,
  type ConversationListFilter,
  type ConversationListUpdate,
} from "@/lib/inbox/conversation-pages";
import {
  fetchConversationById,
  fetchConversationCounts,
  fetchConversationPage,
  type ConversationCounts,
} from "@/lib/inbox/conversation-queries";
import { createDebounced } from "@/lib/inbox/timing";

export type { ConversationCounts };

const SEARCH_DEBOUNCE_MS = 300;
const COUNTS_REFRESH_DEBOUNCE_MS = 800;

/**
 * Owns the server-paginated conversation list: filter state, keyset
 * pages, chip counters, realtime merges and the pinned deep-link row.
 *
 * The page component keeps only the active conversation / thread
 * state and feeds realtime events in through `applyUpdatesNow`
 * (already coalesced by the caller). Everything list-shaped lives
 * here so the merge rules in lib/inbox/conversation-pages.ts are the
 * single implementation.
 */
export function useConversationList(opts: {
  activeConversationId: string | null;
  resyncToken: number;
}) {
  const [statusFilter, setStatusFilter] = useState<
    ConversationStatus | "all"
  >("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [showCampaigns, setShowCampaigns] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  const [items, setItemsState] = useState<Conversation[]>([]);
  const [counts, setCounts] = useState<ConversationCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMoreState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  const [pinnedId, setPinnedIdState] = useState<string | null>(null);

  const filter = useMemo<ConversationListFilter>(
    () => ({
      status: statusFilter,
      unreadOnly,
      showCampaigns,
      search: debouncedSearch,
    }),
    [statusFilter, unreadOnly, showCampaigns, debouncedSearch],
  );

  // Synchronous mirrors: realtime flushes and fetch completions need
  // the current values without waiting for a render, and committing
  // through these helpers keeps ref and state from ever diverging.
  const itemsRef = useRef<Conversation[]>([]);
  const filterRef = useRef(filter);
  const cursorRef = useRef<ConversationCursor | null>(null);
  const hasMoreRef = useRef(false);
  const pinnedIdRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(opts.activeConversationId);
  const loadedBeyondFirstRef = useRef(false);
  const pageSeqRef = useRef(0);
  const countsSeqRef = useRef(0);
  const countsForShowCampaignsRef = useRef<boolean | null>(null);
  const hydratingIdsRef = useRef<Set<string>>(new Set());
  const lastFailedRef = useRef<"first" | "more" | "resync">("first");
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);
  useEffect(() => {
    activeIdRef.current = opts.activeConversationId;
  }, [opts.activeConversationId]);

  const commitItems = useCallback((next: Conversation[]) => {
    itemsRef.current = next;
    setItemsState(next);
  }, []);
  const commitHasMore = useCallback((next: boolean) => {
    hasMoreRef.current = next;
    setHasMoreState(next);
  }, []);
  const commitPinnedId = useCallback((next: string | null) => {
    pinnedIdRef.current = next;
    setPinnedIdState(next);
  }, []);

  // -- counters -------------------------------------------------------------

  const refreshCounts = useCallback(async () => {
    const showCampaignsSnapshot = filterRef.current.showCampaigns;
    const seq = ++countsSeqRef.current;
    try {
      const next = await fetchConversationCounts(
        createClient(),
        showCampaignsSnapshot,
      );
      // A toggle mid-flight makes this answer describe the wrong
      // variant; the toggle's own load refetches counts.
      if (seq !== countsSeqRef.current) return;
      if (filterRef.current.showCampaigns !== showCampaignsSnapshot) return;
      countsForShowCampaignsRef.current = showCampaignsSnapshot;
      setCounts(next);
    } catch (err) {
      console.error("Failed to fetch conversation counts:", err);
    }
  }, []);

  const [countsRefresh] = useState(() =>
    createDebounced(() => {
      void refreshCounts();
    }, COUNTS_REFRESH_DEBOUNCE_MS),
  );
  const scheduleCountsRefresh = useCallback(() => {
    countsRefresh.call();
  }, [countsRefresh]);

  // -- page fetches ---------------------------------------------------------

  const loadFirst = useCallback(async () => {
    const seq = ++pageSeqRef.current;
    const filterSnapshot = filterRef.current;
    setLoading(true);
    setError(null);
    // Counts only depend on the campaigns toggle; refetch them when
    // that variant is not the one currently displayed.
    if (countsForShowCampaignsRef.current !== filterSnapshot.showCampaigns) {
      void refreshCounts();
    }
    try {
      const page = await fetchConversationPage(
        createClient(),
        filterSnapshot,
        null,
      );
      if (seq !== pageSeqRef.current) return;
      commitPinnedId(null);
      cursorRef.current = page.nextCursor;
      loadedBeyondFirstRef.current = false;
      commitHasMore(page.hasMore);
      commitItems(page.rows);
      setFirstLoadDone(true);
    } catch (err) {
      if (seq !== pageSeqRef.current) return;
      console.error("Failed to fetch conversations:", err);
      lastFailedRef.current = "first";
      setError("Não foi possível carregar as conversas.");
      setFirstLoadDone(true);
    } finally {
      if (seq === pageSeqRef.current) setLoading(false);
    }
  }, [commitHasMore, commitItems, commitPinnedId, refreshCounts]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMoreRef.current || !cursorRef.current) return;
    const seq = pageSeqRef.current;
    const filterSnapshot = filterRef.current;
    const cursorSnapshot = cursorRef.current;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await fetchConversationPage(
        createClient(),
        filterSnapshot,
        cursorSnapshot,
      );
      if (seq !== pageSeqRef.current) return;
      cursorRef.current = page.nextCursor;
      loadedBeyondFirstRef.current = true;
      commitHasMore(page.hasMore);
      commitItems(appendConversationPage(itemsRef.current, page.rows));
    } catch (err) {
      if (seq !== pageSeqRef.current) return;
      console.error("Failed to fetch more conversations:", err);
      lastFailedRef.current = "more";
      setError("Não foi possível carregar mais conversas.");
    } finally {
      setLoadingMore(false);
    }
  }, [commitHasMore, commitItems, loadingMore]);

  /**
   * Resync after a long absence / reconnect / manual refresh:
   * refetch ONLY the first page and merge it into the loaded window
   * (deeper scrolled pages survive). Never a full inbox download.
   */
  const resync = useCallback(async () => {
    const seq = ++pageSeqRef.current;
    const filterSnapshot = filterRef.current;
    setError(null);
    void refreshCounts();
    try {
      const page = await fetchConversationPage(
        createClient(),
        filterSnapshot,
        null,
      );
      if (seq !== pageSeqRef.current) return;
      commitItems(
        mergeResyncPage(itemsRef.current, page.rows, {
          filter: filterSnapshot,
          fetchedHasMore: page.hasMore,
          pinnedId: pinnedIdRef.current,
        }),
      );
      if (!page.hasMore) {
        // The filtered set now fits in one page; deeper cursors are
        // meaningless.
        cursorRef.current = page.nextCursor;
        loadedBeyondFirstRef.current = false;
        commitHasMore(false);
      } else if (!loadedBeyondFirstRef.current) {
        cursorRef.current = page.nextCursor;
        commitHasMore(true);
      }
      // Else: keep the deeper cursor/hasMore — paging continues
      // where the operator left off.
      setFirstLoadDone(true);
    } catch (err) {
      if (seq !== pageSeqRef.current) return;
      console.error("Failed to resync conversations:", err);
      lastFailedRef.current = "resync";
      setError("Não foi possível atualizar as conversas.");
    }
  }, [commitHasMore, commitItems, refreshCounts]);

  const retry = useCallback(() => {
    if (lastFailedRef.current === "more") void loadMore();
    else if (lastFailedRef.current === "resync") void resync();
    else void loadFirst();
  }, [loadFirst, loadMore, resync]);

  // First page on mount and whenever the effective filter changes.
  const isFirstFilterRunRef = useRef(true);
  useEffect(() => {
    // loadFirst reads the snapshot from filterRef, which the effect
    // above keeps current; run after it in the same commit.
    filterRef.current = filter;
    if (isFirstFilterRunRef.current) {
      isFirstFilterRunRef.current = false;
    }
    void loadFirst();
  }, [filter, loadFirst]);

  // Resync bumps (long absence / reconnect / manual refresh). The
  // initial token is covered by the mount fetch above.
  const lastResyncTokenRef = useRef(opts.resyncToken);
  useEffect(() => {
    if (opts.resyncToken === lastResyncTokenRef.current) return;
    lastResyncTokenRef.current = opts.resyncToken;
    void resync();
  }, [opts.resyncToken, resync]);

  useEffect(() => {
    return () => {
      countsRefresh.cancel();
      if (searchTimerRef.current !== null) {
        clearTimeout(searchTimerRef.current);
      }
    };
  }, [countsRefresh]);

  // -- realtime / local merges ----------------------------------------------

  const applyUpdatesNow = useCallback(
    (updates: ConversationListUpdate[]) => {
      if (updates.length === 0) return;
      const { items: next, hydrateIds } = mergeConversationUpdates(
        itemsRef.current,
        updates,
        {
          filter: filterRef.current,
          hasMore: hasMoreRef.current,
          cursor: cursorRef.current,
          pinnedId: pinnedIdRef.current,
          activeId: activeIdRef.current,
        },
      );
      if (next !== itemsRef.current) commitItems(next);
      if (
        updates.some(
          (u) =>
            u.kind === "row" ||
            u.kind === "delete" ||
            u.kind === "patch" ||
            u.kind === "preview",
        )
      ) {
        scheduleCountsRefresh();
      }
      for (const id of hydrateIds) {
        if (hydratingIdsRef.current.has(id)) continue;
        hydratingIdsRef.current.add(id);
        void (async () => {
          try {
            const conversation = await fetchConversationById(
              createClient(),
              id,
            );
            if (conversation) {
              applyUpdatesNow([{ kind: "hydrated", conversation }]);
            }
          } catch (err) {
            console.error("Failed to hydrate conversation:", err);
          } finally {
            hydratingIdsRef.current.delete(id);
          }
        })();
      }
    },
    [commitItems, scheduleCountsRefresh],
  );

  const patchItem = useCallback(
    (id: string, patch: Partial<Conversation>) => {
      applyUpdatesNow([{ kind: "patch", id, patch }]);
    },
    [applyUpdatesNow],
  );

  const removeItem = useCallback(
    (id: string) => {
      applyUpdatesNow([{ kind: "delete", id }]);
    },
    [applyUpdatesNow],
  );

  /**
   * Inject a conversation fetched by id (deep-link / archive undo).
   * Pinned only when it would not pass the current filter — a row
   * that passes behaves like any other loaded row.
   */
  const injectItem = useCallback(
    (conversation: Conversation, opts: { pin: boolean }) => {
      if (
        opts.pin &&
        !passesConversationFilter(conversation, filterRef.current)
      ) {
        commitPinnedId(conversation.id);
      }
      commitItems(upsertConversation(itemsRef.current, conversation));
    },
    [commitItems, commitPinnedId],
  );

  /**
   * Drop the pin when navigating away from the pinned row; if it
   * does not pass the current filter it leaves the list then, not
   * while its thread was open.
   */
  const clearPinnedExcept = useCallback(
    (keepId: string | null) => {
      const pinned = pinnedIdRef.current;
      if (!pinned || pinned === keepId) return;
      commitPinnedId(null);
      const row = itemsRef.current.find((c) => c.id === pinned);
      if (row && !passesConversationFilter(row, filterRef.current)) {
        commitItems(itemsRef.current.filter((c) => c.id !== pinned));
      }
    },
    [commitItems, commitPinnedId],
  );

  // -- filter setters --------------------------------------------------------

  const onSearchChange = useCallback((value: string) => {
    setSearchInput(value);
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current);
    }
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      setDebouncedSearch(value);
    }, SEARCH_DEBOUNCE_MS);
  }, []);

  const clearFilters = useCallback(() => {
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    setSearchInput("");
    setDebouncedSearch("");
    setStatusFilter("all");
    setUnreadOnly(false);
  }, []);

  const toggleUnreadOnly = useCallback(() => {
    setUnreadOnly((v) => !v);
  }, []);
  const toggleShowCampaigns = useCallback(() => {
    setShowCampaigns((v) => !v);
  }, []);

  return {
    items,
    counts,
    loading,
    loadingMore,
    hasMore,
    error,
    firstLoadDone,
    pinnedId,
    statusFilter,
    unreadOnly,
    showCampaigns,
    searchInput,
    setStatusFilter,
    toggleUnreadOnly,
    toggleShowCampaigns,
    onSearchChange,
    clearFilters,
    loadMore,
    retry,
    applyUpdatesNow,
    patchItem,
    removeItem,
    injectItem,
    clearPinnedExcept,
  };
}
