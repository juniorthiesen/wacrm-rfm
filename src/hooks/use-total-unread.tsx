"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createClient } from "@/lib/supabase/client";
import { createDebounced } from "@/lib/inbox/timing";

/**
 * THE unread scope, single-sourced: non-archived conversations with
 * at least one unread inbound message. The sidebar badge and the
 * inbox "Não lidas" chip both read this context, so the two numbers
 * can never diverge — and there is exactly ONE count query and ONE
 * realtime channel for the whole dashboard, instead of one per
 * consumer (the old hook mounted twice on the inbox screen).
 *
 * The count is an exact head count (no rows transferred). Realtime
 * conversation events schedule a debounced recount rather than
 * maintaining a local id→unread mirror: the mirror needed an initial
 * fetch of every unread row (silently truncated at PostgREST's
 * 1000-row cap on large inboxes) and could drift on missed events,
 * while a head count is always exact and cheap with the
 * conversations indexes.
 */

const TotalUnreadContext = createContext<number | null>(null);

const RECOUNT_DEBOUNCE_MS = 300;

export function TotalUnreadProvider({ children }: { children: ReactNode }) {
  const [total, setTotal] = useState(0);
  const seqRef = useRef(0);

  const recount = useCallback(async () => {
    const seq = ++seqRef.current;
    const supabase = createClient();
    const { count, error } = await supabase
      .from("conversations")
      .select("id", { count: "exact", head: true })
      .is("archived_at", null)
      .gt("unread_count", 0);
    if (error || seq !== seqRef.current) return;
    setTotal(count ?? 0);
  }, []);

  useEffect(() => {
    void (async () => {
      await recount();
    })();
    const scheduleRecount = createDebounced(() => {
      void recount();
    }, RECOUNT_DEBOUNCE_MS);
    const supabase = createClient();
    const channel = supabase
      .channel("total-unread")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        () => {
          scheduleRecount.call();
        },
      )
      .subscribe((status) => {
        // Initial subscribe and every reconnect: events may have been
        // missed while the socket was down, so recount from source.
        if (status === "SUBSCRIBED") void recount();
      });
    return () => {
      scheduleRecount.cancel();
      supabase.removeChannel(channel);
    };
  }, [recount]);

  return (
    <TotalUnreadContext.Provider value={total}>
      {children}
    </TotalUnreadContext.Provider>
  );
}

export function useTotalUnread(): number {
  const total = useContext(TotalUnreadContext);
  if (total === null) {
    throw new Error(
      "useTotalUnread must be used inside <TotalUnreadProvider>",
    );
  }
  return total;
}
