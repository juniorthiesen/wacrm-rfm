"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Conversation } from "@/types";

/**
 * Count of conversations that need attention: non-archived with at
 * least one unread inbound message. This is THE unread scope — the
 * sidebar badge and the inbox "Não lidas" chip both read this hook so
 * the two numbers always mean the same thing. Archived threads are
 * excluded (the inbox list hides them; an inbound message clears
 * archived_at and the thread resurfaces, unread included). Campaign
 * noise never counts: by definition it has unread_count = 0.
 *
 * The query filters server-side (archived_at IS NULL, unread_count > 0)
 * instead of scanning the whole table, so PostgREST's default row cap
 * cannot silently truncate the count on large inboxes.
 */
export function useTotalUnread(): number {
  const [total, setTotal] = useState(0);

  // Keep a live local mirror of {id: unread_count} so INSERT/UPDATE/DELETE
  // events can adjust the total in O(1) without refetching.
  const countsRef = useRef<Map<string, number>>(new Map());
  // Unique channel per hook instance: sidebar + inbox chip mount this
  // hook at the same time, and Supabase rejects duplicate channel topics.
  const channelSuffix = useId().replace(/[^a-zA-Z0-9]/g, "");

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    // Initial load. RLS scopes this to the signed-in user automatically —
    // no explicit user_id filter needed here.
    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select("id, unread_count")
        .is("archived_at", null)
        .gt("unread_count", 0);
      if (cancelled || error || !data) return;

      const map = new Map<string, number>();
      let sum = 0;
      for (const row of data as { id: string; unread_count: number }[]) {
        const n = row.unread_count ?? 0;
        map.set(row.id, n);
        if (n > 0) sum += 1;
      }
      countsRef.current = map;
      setTotal(sum);
    })();

    const channel = supabase
      .channel(`total-unread-${channelSuffix}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        (payload) => {
          const map = countsRef.current;
          if (payload.eventType === "DELETE") {
            const oldRow = payload.old as Partial<Conversation>;
            if (oldRow.id) map.delete(oldRow.id);
          } else {
            const row = payload.new as Conversation;
            // Archived threads leave the scope even if still unread.
            if (row.archived_at) map.delete(row.id);
            else map.set(row.id, row.unread_count ?? 0);
          }
          // Recompute — cheap, conversations per user stay small.
          let sum = 0;
          for (const n of map.values()) if (n > 0) sum += 1;
          setTotal(sum);
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [channelSuffix]);

  return total;
}
