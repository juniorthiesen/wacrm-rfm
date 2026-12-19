/**
 * Per-conversation composer drafts (Impeccable F14, P0).
 *
 * The draft TEXT is persisted in localStorage keyed by conversationId so
 * switching threads (or reloading) restores exactly what was typed for
 * that customer — and never leaks it into another customer's composer.
 *
 * Attachments (File objects) cannot go to localStorage; the composer
 * keeps them in an in-memory map keyed by conversationId for the
 * lifetime of the page session. That limitation is intentional and
 * documented in message-composer.tsx: a reload drops a pending
 * attachment, but it can never be sent to the wrong conversation.
 */

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = "wacrm:inbox-draft:";

export function draftKey(conversationId: string): string {
  return `${PREFIX}${conversationId}`;
}

function defaultStorage(): DraftStorage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    // Private mode / storage disabled — drafts become session-only.
    return null;
  }
}

export function loadDraftText(
  conversationId: string,
  storage: DraftStorage | null = defaultStorage(),
): string {
  if (!conversationId || !storage) return "";
  try {
    return storage.getItem(draftKey(conversationId)) ?? "";
  } catch {
    return "";
  }
}

export function saveDraftText(
  conversationId: string,
  text: string,
  storage: DraftStorage | null = defaultStorage(),
): void {
  if (!conversationId || !storage) return;
  try {
    if (text) storage.setItem(draftKey(conversationId), text);
    else storage.removeItem(draftKey(conversationId));
  } catch {
    // Quota/privacy errors must never break typing.
  }
}

export function clearDraftText(
  conversationId: string,
  storage: DraftStorage | null = defaultStorage(),
): void {
  saveDraftText(conversationId, "", storage);
}
