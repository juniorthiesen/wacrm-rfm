import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCoalescer,
  createDebounced,
  RESYNC_AWAY_THRESHOLD_MS,
  shouldResyncAfterAway,
} from "./timing";

describe("createCoalescer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("batches a burst into one flush after the window", () => {
    const flush = vi.fn();
    const coalescer = createCoalescer<number>(flush, 250);
    coalescer.push(1);
    vi.advanceTimersByTime(100);
    coalescer.push(2);
    coalescer.push(3);
    expect(flush).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith([1, 2, 3]);
    expect(coalescer.pending).toBe(0);
  });

  it("flushes on a fixed window even under a continuous stream", () => {
    const flush = vi.fn();
    const coalescer = createCoalescer<number>(flush, 250);
    coalescer.push(1);
    vi.advanceTimersByTime(200);
    coalescer.push(2);
    vi.advanceTimersByTime(50);
    expect(flush).toHaveBeenCalledWith([1, 2]);
    coalescer.push(3);
    vi.advanceTimersByTime(250);
    expect(flush).toHaveBeenCalledWith([3]);
  });

  it("flushNow and cancel behave", () => {
    const flush = vi.fn();
    const coalescer = createCoalescer<number>(flush, 250);
    coalescer.push(1);
    coalescer.flushNow();
    expect(flush).toHaveBeenCalledWith([1]);
    coalescer.push(2);
    coalescer.cancel();
    vi.advanceTimersByTime(1000);
    expect(flush).toHaveBeenCalledTimes(1);
  });
});

describe("createDebounced", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("only runs with the last args after the quiet period", () => {
    const fn = vi.fn();
    const debounced = createDebounced(fn, 300);
    debounced.call("a");
    vi.advanceTimersByTime(200);
    debounced.call("ab");
    vi.advanceTimersByTime(200);
    debounced.call("abc");
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("abc");
  });

  it("flush runs immediately, cancel drops the pending call", () => {
    const fn = vi.fn();
    const debounced = createDebounced(fn, 300);
    debounced.call("draft");
    debounced.flush();
    expect(fn).toHaveBeenCalledWith("draft");
    debounced.call("other");
    debounced.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(debounced.pending).toBe(false);
  });
});

describe("shouldResyncAfterAway", () => {
  it("requires the full away threshold", () => {
    expect(shouldResyncAfterAway(null)).toBe(false);
    expect(shouldResyncAfterAway(0)).toBe(false);
    expect(shouldResyncAfterAway(RESYNC_AWAY_THRESHOLD_MS - 1)).toBe(false);
    expect(shouldResyncAfterAway(RESYNC_AWAY_THRESHOLD_MS)).toBe(true);
    expect(shouldResyncAfterAway(10 * 60 * 1000)).toBe(true);
  });
});
