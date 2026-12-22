"use client";

import { useState, useRef, useCallback, useEffect, KeyboardEvent } from "react";
import {
  Send,
  LayoutTemplate,
  Paperclip,
  ImageIcon,
  FileText,
  Music,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ReplyQuote } from "./reply-quote";
import { AiSuggestButton } from "./ai-suggest-button";
import { useTranslation } from "@/hooks/use-translation";
import { formatNumber } from "@/lib/format";
import {
  clearDraftText,
  loadDraftText,
  saveDraftText,
} from "@/lib/inbox/drafts";
import { createDebounced } from "@/lib/inbox/timing";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

type WaMediaType = "image" | "audio" | "video" | "document";

interface PendingMedia {
  file: File;
  objectUrl: string;
  mediaType: WaMediaType;
}

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

interface MessageComposerProps {
  conversationId: string;
  sessionExpired: boolean;
  onSend: (text: string, replyToId?: string) => void;
  onSendMedia: (file: File, caption?: string) => Promise<void>;
  onOpenTemplates: () => void;
  replyTo?: ReplyDraft | null;
  onClearReply?: () => void;
  lastInboundText?: string | null;
  contactId?: string | null;
}

/**
 * Pending attachments keyed by conversationId (F14). File objects can't
 * be persisted to localStorage, so attachments live in memory for the
 * page session: switching threads restores each conversation's own
 * attachment, a reload drops it — but it can never leak into (or be
 * sent to) another customer's thread.
 */
const pendingMediaByConversation = new Map<string, PendingMedia>();

const QUICK_REPLIES_KEY = "wacrm:inbox-quick-replies";
const HINT_DISMISSED_KEY = "wacrm:inbox-composer-hint-dismissed";

function loadQuickReplies(): string[] {
  try {
    const raw = window.localStorage.getItem(QUICK_REPLIES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024)
    return `${formatNumber(bytes / 1024, { fractionDigits: 1 })} KB`;
  return `${formatNumber(bytes / (1024 * 1024), { fractionDigits: 1 })} MB`;
}

function mimeToWaMediaType(mime: string): WaMediaType {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "document";
}

export function MessageComposer({
  conversationId,
  sessionExpired,
  onSend,
  onSendMedia,
  onOpenTemplates,
  replyTo,
  onClearReply,
  lastInboundText,
  contactId,
}: MessageComposerProps) {
  const { t } = useTranslation();
  // Draft is per conversation (F14): text restores from localStorage,
  // attachment from the in-memory map above. The thread also keys this
  // component by conversationId, so initializers run per thread.
  const [text, setTextState] = useState(() => loadDraftText(conversationId));
  const [sending, setSending] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [pendingMedia, setPendingMediaState] = useState<PendingMedia | null>(
    () => pendingMediaByConversation.get(conversationId) ?? null,
  );
  const [quickReplies, setQuickReplies] = useState<string[]>([]);
  const [hintDismissed, setHintDismissed] = useState(true);

  // Draft persistence is debounced (300ms): typing used to write to
  // localStorage on every keystroke. The pending write flushes on
  // unmount (thread switch — this component is keyed by
  // conversationId) and on pagehide (tab close), so no draft is lost
  // to the debounce window.
  const [persistDraft] = useState(() =>
    createDebounced((id: string, value: string) => {
      saveDraftText(id, value);
    }, 300),
  );
  const textRef = useRef(text);
  useEffect(() => {
    const flush = () => persistDraft.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      persistDraft.flush();
    };
  }, [persistDraft]);

  /** Set draft text AND persist it (debounced) under this conversation only. */
  const setText = useCallback(
    (next: string | ((prev: string) => string)) => {
      const value =
        typeof next === "function" ? next(textRef.current) : next;
      textRef.current = value;
      setTextState(value);
      persistDraft.call(conversationId, value);
    },
    [conversationId, persistDraft],
  );

  const setPendingMedia = useCallback(
    (next: PendingMedia | null) => {
      if (next) pendingMediaByConversation.set(conversationId, next);
      else pendingMediaByConversation.delete(conversationId);
      setPendingMediaState(next);
    },
    [conversationId],
  );

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, []);

  useEffect(() => {
    setQuickReplies(loadQuickReplies());
    try {
      setHintDismissed(
        window.localStorage.getItem(HINT_DISMISSED_KEY) === "1",
      );
    } catch {
      setHintDismissed(false);
    }
    requestAnimationFrame(adjustHeight);
  }, [adjustHeight]);

  const clearPendingMedia = useCallback(() => {
    setPendingMediaState((prev) => {
      if (prev) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
    pendingMediaByConversation.delete(conversationId);
  }, [conversationId]);

  const handleFileSelected = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const objectUrl = URL.createObjectURL(file);
      const mediaType = mimeToWaMediaType(file.type);
      const previous = pendingMediaByConversation.get(conversationId);
      if (previous) URL.revokeObjectURL(previous.objectUrl);
      setPendingMedia({ file, objectUrl, mediaType });
      setAttachOpen(false);
      e.target.value = "";
      // Focus caption input after selection
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [conversationId, setPendingMedia],
  );

  const handleSend = useCallback(async () => {
    if (sending || sessionExpired) return;

    if (pendingMedia) {
      setSending(true);
      try {
        await onSendMedia(pendingMedia.file, text.trim() || undefined);
        clearPendingMedia();
        clearDraftText(conversationId);
        setText("");
        if (textareaRef.current) textareaRef.current.style.height = "auto";
      } finally {
        setSending(false);
      }
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    try {
      onSend(trimmed, replyTo?.id);
      clearDraftText(conversationId);
      setText("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    } finally {
      setSending(false);
    }
  }, [
    text,
    sending,
    sessionExpired,
    pendingMedia,
    onSend,
    onSendMedia,
    clearPendingMedia,
    replyTo?.id,
    conversationId,
    setText,
  ]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setText(e.target.value);
      adjustHeight();
    },
    [adjustHeight, setText],
  );

  // Quick replies (F26): typing "/" at the start filters the operator's
  // own saved replies (localStorage). No canned content is shipped.
  const quickQuery = text.startsWith("/") ? text.slice(1).toLowerCase() : null;
  const matchingQuickReplies =
    quickQuery === null
      ? []
      : quickReplies.filter((r) => r.toLowerCase().includes(quickQuery));

  const persistQuickReplies = useCallback((next: string[]) => {
    setQuickReplies(next);
    try {
      window.localStorage.setItem(QUICK_REPLIES_KEY, JSON.stringify(next));
    } catch {
      // Session-only if storage is unavailable.
    }
  }, []);

  const saveAsQuickReply = useCallback(() => {
    const value = text.trim();
    if (!value || value.startsWith("/") || quickReplies.includes(value)) return;
    persistQuickReplies([...quickReplies, value]);
  }, [text, quickReplies, persistQuickReplies]);

  const dismissHint = useCallback(() => {
    setHintDismissed(true);
    try {
      window.localStorage.setItem(HINT_DISMISSED_KEY, "1");
    } catch {
      // ignore
    }
  }, []);

  const canSend = !sessionExpired && !sending && (pendingMedia !== null || text.trim().length > 0);

  return (
    <div className="border-t border-slate-800 bg-slate-900 p-3">
      {replyTo && (
        <div className="mb-2">
          <ReplyQuote
            authorLabel={replyTo.authorLabel}
            preview={replyTo.preview}
            onDismiss={onClearReply}
          />
        </div>
      )}

      {/* Media preview strip */}
      {pendingMedia && (
        <div className="mb-2 flex items-center gap-3 rounded-xl border border-slate-700 bg-slate-800 p-2">
          {pendingMedia.mediaType === "image" ? (
            <img
              src={pendingMedia.objectUrl}
              alt="Pré-visualização do anexo"
              className="h-12 w-12 rounded-lg object-cover"
            />
          ) : pendingMedia.mediaType === "video" ? (
            <video
              src={pendingMedia.objectUrl}
              className="h-12 w-12 rounded-lg object-cover"
            />
          ) : pendingMedia.mediaType === "audio" ? (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-700">
              <Music className="h-5 w-5 text-primary" />
            </div>
          ) : (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-700">
              <FileText className="h-5 w-5 text-blue-400" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-slate-200">
              {pendingMedia.file.name}
            </p>
            <p className="text-xs text-slate-500">
              {formatBytes(pendingMedia.file.size)}
            </p>
          </div>
          <button
            type="button"
            onClick={clearPendingMedia}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-700 hover:text-white"
            title="Remover anexo"
            aria-label="Remover anexo"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {sessionExpired && (
        <div className="mb-2 flex items-center justify-between rounded-lg bg-amber-500/10 px-3 py-2">
          <p className="text-xs text-amber-400">
            {t("inbox.sessionExpiredWarning")}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-amber-400 hover:text-amber-300"
            onClick={onOpenTemplates}
          >
            <LayoutTemplate className="mr-1 h-3 w-3" />
            {t("inbox.templatesButton")}
          </Button>
        </div>
      )}

      {quickQuery !== null && (
        <div
          className="mb-2 rounded-xl border border-slate-700 bg-slate-800 p-2"
          role="listbox"
          aria-label="Respostas rápidas"
        >
          {matchingQuickReplies.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-slate-400">
              Nenhuma resposta rápida salva. Escreva uma mensagem e use
              “Salvar como resposta rápida” abaixo para criar a primeira.
            </p>
          ) : (
            matchingQuickReplies.map((reply) => (
              <div key={reply} className="flex items-center gap-1">
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  className="min-h-11 flex-1 rounded-lg px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-700"
                  onClick={() => {
                    setText(reply);
                    requestAnimationFrame(() => {
                      adjustHeight();
                      textareaRef.current?.focus();
                    });
                  }}
                >
                  {reply}
                </button>
                <button
                  type="button"
                  aria-label={`Excluir resposta rápida: ${reply}`}
                  title="Excluir resposta rápida"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-700 hover:text-white"
                  onClick={() =>
                    persistQuickReplies(quickReplies.filter((r) => r !== reply))
                  }
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <div className="flex items-end gap-2">
        {/* Template button */}
        <Button
          variant="ghost"
          size="sm"
          className="h-11 w-11 shrink-0 p-0 text-slate-400 hover:text-white"
          onClick={onOpenTemplates}
          title={t("inbox.sendTemplateTooltip")}
          aria-label={t("inbox.sendTemplateTooltip")}
        >
          <LayoutTemplate className="h-4 w-4" />
        </Button>

        {/* Attach button */}
        <Popover open={attachOpen} onOpenChange={setAttachOpen}>
          <PopoverTrigger
            className={cn(
              "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-50",
              pendingMedia && "text-primary",
            )}
            title="Anexar arquivo"
            aria-label="Anexar arquivo"
            disabled={sessionExpired}
          >
            <Paperclip className="h-4 w-4" />
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="start"
            className="w-44 border-slate-700 bg-slate-800 p-1"
          >
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-slate-700"
              onClick={() => imageInputRef.current?.click()}
            >
              <ImageIcon className="h-4 w-4 text-emerald-400" />
              Imagem / Vídeo
            </button>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-slate-700"
              onClick={() => documentInputRef.current?.click()}
            >
              <FileText className="h-4 w-4 text-blue-400" />
              Documento
            </button>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-slate-700"
              onClick={() => audioInputRef.current?.click()}
            >
              <Music className="h-4 w-4 text-purple-400" />
              Áudio
            </button>
          </PopoverContent>
        </Popover>

        {/* Hidden file inputs */}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/3gpp"
          className="hidden"
          onChange={handleFileSelected}
        />
        <input
          ref={documentInputRef}
          type="file"
          accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain"
          className="hidden"
          onChange={handleFileSelected}
        />
        <input
          ref={audioInputRef}
          type="file"
          accept="audio/aac,audio/mp4,audio/mpeg,audio/amr,audio/ogg,.ogg,.mp3,.m4a,.aac,.amr"
          className="hidden"
          onChange={handleFileSelected}
        />

        <AiSuggestButton
          lastInboundText={lastInboundText ?? null}
          contactId={contactId ?? null}
          disabled={sessionExpired}
          onAccept={(suggestion) => {
            setText(suggestion);
            requestAnimationFrame(adjustHeight);
            textareaRef.current?.focus();
          }}
          onAppend={(suggestion) => {
            setText((prev) => (prev ? `${prev}\n${suggestion}` : suggestion));
            requestAnimationFrame(adjustHeight);
            textareaRef.current?.focus();
          }}
        />

        <textarea
          ref={textareaRef}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          placeholder={
            sessionExpired
              ? t("inbox.sessionExpiredPlaceholder")
              : pendingMedia
                ? "Adicionar legenda (opcional)…"
                : t("inbox.typeMessagePlaceholder")
          }
          disabled={sessionExpired}
          aria-label="Mensagem"
          rows={1}
          className={cn(
            "min-h-11 flex-1 resize-none rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition-colors focus:border-primary/50",
            sessionExpired && "cursor-not-allowed opacity-50",
          )}
        />

        <Button
          size="sm"
          className="h-11 w-11 shrink-0 bg-primary p-0 hover:bg-primary/90 disabled:bg-slate-800 disabled:text-slate-500 disabled:opacity-100 disabled:hover:bg-slate-800"
          disabled={!canSend}
          onClick={handleSend}
          aria-label="Enviar mensagem"
          title="Enviar mensagem"
        >
          <Send className="h-4 w-4" />
        </Button>
      </div>

      {!hintDismissed && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-xs text-slate-500">
          <span>
            {t("inbox.quickRepliesHint")} · Enter envia · Shift+Enter quebra
            linha
          </span>
          {text.trim() && !text.startsWith("/") && (
            <button
              type="button"
              onClick={saveAsQuickReply}
              className="min-h-9 rounded-md px-2 font-medium text-slate-400 underline-offset-2 hover:text-white hover:underline"
            >
              Salvar como resposta rápida
            </button>
          )}
          <button
            type="button"
            onClick={dismissHint}
            aria-label="Ocultar dica do campo de mensagem"
            className="flex h-9 w-9 items-center justify-center rounded-full text-slate-500 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
