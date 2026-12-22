/**
 * Small timing primitives for the inbox performance work.
 *
 * - `createCoalescer`: batch realtime events for a short window so a
 *   burst (broadcast blast, webhook fan-out) becomes ONE state update
 *   instead of one render per event.
 * - `createDebounced`: trailing debounce with flush/cancel, used for
 *   persisting the composer draft (was: localStorage write per key).
 * - Resync policy: only refetch after the tab was away long enough
 *   that the realtime socket plausibly missed events. Short tab
 *   switches keep the socket (and its events) alive, so refetching on
 *   every visibilitychange was pure waste — especially when the
 *   "refetch" used to page through the whole inbox.
 */

export interface Coalescer<T> {
  push: (item: T) => void;
  flushNow: () => void;
  cancel: () => void;
  readonly pending: number;
}

export function createCoalescer<T>(
  flush: (items: T[]) => void,
  delayMs: number,
): Coalescer<T> {
  let buffer: T[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flushNow = () => {
    clearTimer();
    if (buffer.length === 0) return;
    const items = buffer;
    buffer = [];
    flush(items);
  };

  return {
    push(item: T) {
      buffer.push(item);
      // Fixed window from the FIRST event of the burst (not sliding):
      // a continuous stream still flushes every `delayMs` instead of
      // starving the UI until the stream stops.
      if (timer === null) {
        timer = setTimeout(flushNow, delayMs);
      }
    },
    flushNow,
    cancel() {
      clearTimer();
      buffer = [];
    },
    get pending() {
      return buffer.length;
    },
  };
}

export interface Debounced<A extends unknown[]> {
  call: (...args: A) => void;
  flush: () => void;
  cancel: () => void;
  readonly pending: boolean;
}

export function createDebounced<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number,
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: A | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = () => {
    clearTimer();
    if (lastArgs === null) return;
    const args = lastArgs;
    lastArgs = null;
    fn(...args);
  };

  return {
    call(...args: A) {
      lastArgs = args;
      clearTimer();
      timer = setTimeout(flush, delayMs);
    },
    flush,
    cancel() {
      clearTimer();
      lastArgs = null;
    },
    get pending() {
      return lastArgs !== null;
    },
  };
}

/** How long the tab must stay hidden before a resync is worthwhile. */
export const RESYNC_AWAY_THRESHOLD_MS = 2 * 60 * 1000;

/**
 * A realtime disconnect shorter than this is treated as a flap: the
 * socket usually replays nothing, but flapping reconnects would
 * otherwise trigger a resync storm. Anything longer definitely lost
 * events, so we resync (now a cheap first-page merge, not a full
 * inbox download).
 */
export const RESYNC_DISCONNECT_THRESHOLD_MS = 5 * 1000;

export function shouldResyncAfterAway(
  awayMs: number | null | undefined,
  thresholdMs: number = RESYNC_AWAY_THRESHOLD_MS,
): boolean {
  if (awayMs === null || awayMs === undefined) return false;
  return awayMs >= thresholdMs;
}
