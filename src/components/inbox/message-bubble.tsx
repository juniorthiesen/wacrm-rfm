"use client";

import { memo, useState, useEffect, useCallback, useRef } from "react";
import { cn } from "@/lib/utils";
import type { Message, MessageReaction } from "@/types";
import {
  Clock,
  Check,
  CheckCheck,
  XCircle,
  FileText,
  MapPin,
  LayoutTemplate,
  ImageOff,
  CornerDownLeft,
  Link as LinkIcon,
  Phone,
  MessageSquare,
  Download,
} from "lucide-react";
import { format } from "date-fns";
import { ReplyQuote } from "./reply-quote";
import { MessageReactions } from "./message-reactions";

interface MessageBubbleProps {
  message: Message;
  /** Pre-computed quote info for messages that reply to another. */
  reply?: { authorLabel: string; preview: string } | null;
  reactions?: MessageReaction[];
  currentUserId?: string;
  onToggleReaction?: (emoji: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  sending: "Enviando",
  sent: "Enviada",
  delivered: "Entregue",
  read: "Lida",
  failed: "Falhou ao enviar",
};

function StatusIcon({ status }: { status: Message["status"] }) {
  const label = STATUS_LABELS[status];
  if (!label) return null;
  const icon = (() => {
    switch (status) {
      case "sending":
        return <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden />;
      case "sent":
        return <Check className="h-3.5 w-3.5 text-slate-400" aria-hidden />;
      case "delivered":
        return <CheckCheck className="h-3.5 w-3.5 text-slate-400" aria-hidden />;
      case "read":
        return <CheckCheck className="h-3.5 w-3.5 text-blue-400" aria-hidden />;
      case "failed":
        return <XCircle className="h-3.5 w-3.5 text-red-400" aria-hidden />;
      default:
        return null;
    }
  })();
  // Ticks are not color-only for assistive tech (F16): role + label.
  return (
    <span role="img" aria-label={`Status da mensagem: ${label}`} title={label}>
      {icon}
    </span>
  );
}

function MediaUnavailable({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-slate-700/40 px-3 py-2 text-xs text-slate-300">
      <ImageOff className="h-4 w-4 shrink-0 text-slate-500" />
      <span>{label} indisponível</span>
    </div>
  );
}

function MediaImage({
  url,
  alt,
  downloadName,
}: {
  url: string;
  alt: string;
  downloadName?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  // Media is fetched only when the bubble approaches the viewport:
  // opening a thread with dozens of photos used to fire every proxy
  // fetch at once, most for images far above the fold. The
  // placeholder keeps the same box so scroll position is stable.
  const [nearViewport, setNearViewport] = useState(false);
  const placeholderRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (nearViewport) return;
    const el = placeholderRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [nearViewport]);

  const loadImage = useCallback(async () => {
    if (!url) return;

    // Proxy URLs need auth fetch to create blob URL
    if (url.startsWith("/api/whatsapp/media/")) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error("Failed to load media");
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        setSrc(blobUrl);
      } catch {
        setError(true);
      } finally {
        setLoading(false);
      }
    } else {
      setSrc(url);
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    if (nearViewport) void loadImage();
  }, [loadImage, nearViewport]);

  // Separate effect keyed on `src` itself so the cleanup always revokes the
  // blob URL that's actually current, instead of a stale one captured by
  // the effect above (which only re-runs when `url`/`loadImage` changes).
  useEffect(() => {
    return () => {
      if (src?.startsWith("blob:")) {
        URL.revokeObjectURL(src);
      }
    };
  }, [src]);

  if (error) {
    return (
      <div className="flex h-40 w-60 items-center justify-center rounded-lg bg-slate-700">
        <ImageOff className="h-8 w-8 text-slate-500" />
      </div>
    );
  }

  if (loading) {
    return (
      <div
        ref={placeholderRef}
        className="flex h-40 w-60 items-center justify-center rounded-lg bg-slate-700"
        aria-label={nearViewport ? "Carregando imagem" : undefined}
      >
        {nearViewport && (
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        )}
      </div>
    );
  }

  return (
    <div className="group relative inline-block">
      <img
        src={src ?? ""}
        alt={alt}
        loading="lazy"
        decoding="async"
        className="max-h-64 max-w-60 rounded-lg object-cover"
        onError={() => setError(true)}
      />
      {src && (
        <a
          href={src}
          download={downloadName ?? "imagem.jpg"}
          title="Baixar imagem"
          aria-label="Baixar imagem"
          className="absolute bottom-1.5 right-1.5 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Download className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}

function MessageContent({ message }: { message: Message }) {
  switch (message.content_type) {
    case "text":
      return (
        <p className="whitespace-pre-wrap break-words text-sm">
          {message.content_text}
        </p>
      );

    case "image":
      return (
        <div>
          {message.media_url ? (
            <MediaImage
              url={message.media_url}
              alt="Imagem compartilhada"
              downloadName={`imagem-${message.id}.jpg`}
            />
          ) : (
            <MediaUnavailable label="Imagem" />
          )}
          {message.content_text && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">
              {message.content_text}
            </p>
          )}
        </div>
      );

    case "video":
      return (
        <div>
          {message.media_url ? (
            <video
              src={message.media_url}
              controls
              preload="none"
              className="max-h-64 max-w-60 rounded-lg"
            />
          ) : (
            <MediaUnavailable label="Vídeo" />
          )}
          {message.content_text && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">
              {message.content_text}
            </p>
          )}
        </div>
      );

    case "audio":
      return (
        <div>
          {message.media_url ? (
            <audio src={message.media_url} controls preload="none" className="max-w-60" />
          ) : (
            <MediaUnavailable label="Áudio" />
          )}
        </div>
      );

    case "document":
      if (!message.media_url) {
        return <MediaUnavailable label={message.content_text || "Documento"} />;
      }
      return (
        <a
          href={message.media_url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 rounded-lg bg-slate-700/50 px-3 py-2 text-sm hover:bg-slate-700"
        >
          <FileText className="h-5 w-5 shrink-0 text-slate-400" />
          <span className="truncate">
            {message.content_text || "Documento"}
          </span>
        </a>
      );

    case "template":
      return (
        <div>
          <span className="mb-1 inline-flex items-center gap-1 rounded bg-primary/20 px-1.5 py-0.5 text-xs font-medium text-primary">
            <LayoutTemplate className="h-3 w-3" />
            Modelo
          </span>
          {message.content_text && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">
              {message.content_text}
            </p>
          )}
          {message.template_buttons && message.template_buttons.length > 0 && (
            <div className="mt-2 flex flex-col gap-1 border-t border-white/15 pt-2">
              {message.template_buttons.map((btn, i) => (
                <div
                  key={i}
                  className="flex items-center gap-1.5 rounded-md bg-black/10 px-2 py-1 text-xs font-medium"
                >
                  {btn.type === "URL" && (
                    <LinkIcon className="h-3 w-3 shrink-0" />
                  )}
                  {btn.type === "PHONE_NUMBER" && (
                    <Phone className="h-3 w-3 shrink-0" />
                  )}
                  {btn.type !== "URL" && btn.type !== "PHONE_NUMBER" && (
                    <MessageSquare className="h-3 w-3 shrink-0" />
                  )}
                  <span className="truncate">{btn.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      );

    case "location":
      return (
        <div className="flex items-center gap-2 text-sm">
          <MapPin className="h-4 w-4 shrink-0 text-slate-400" />
          <span>{message.content_text || "Localização compartilhada"}</span>
        </div>
      );

    case "interactive": {
      // Customer tapped a reply button or list row on a message the bot
      // sent. We show the tapped option's title (already in content_text,
      // set by parseMessageContent in the webhook) with a small affordance
      // so agents reading the inbox can tell at a glance that this is a
      // tap rather than the customer typing the same words.
      return (
        <div className="flex flex-col gap-0.5">
          <span className="inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-slate-400">
            <CornerDownLeft className="h-3 w-3" />
            Resposta por botão
          </span>
          <p className="whitespace-pre-wrap break-words text-sm">
            {message.content_text || "[Resposta interativa]"}
          </p>
        </div>
      );
    }

    default:
      return (
        <p className="whitespace-pre-wrap break-words text-sm">
          {message.content_text || "[Tipo de mensagem não suportado]"}
        </p>
      );
  }
}

// Memoised: a realtime arrival re-renders the thread, but only the
// bubbles whose message/reactions actually changed re-render. The
// thread passes stable callbacks and identity-preserved messages.
export const MessageBubble = memo(function MessageBubble({
  message,
  reply,
  reactions,
  currentUserId,
  onToggleReaction,
}: MessageBubbleProps) {
  const isAgent = message.sender_type === "agent" || message.sender_type === "bot";
  const time = format(new Date(message.created_at), "HH:mm");

  // Row alignment + width cap are owned by <MessageActions> so its hover
  // group matches the bubble's content area, not the full row.
  return (
    <div
      className={cn(
        "flex flex-col",
        isAgent ? "items-end" : "items-start",
      )}
    >
      <div
        className={cn(
          "relative rounded-2xl px-3 py-2",
          isAgent
            ? "rounded-br-md bg-primary text-primary-foreground"
            : "rounded-bl-md bg-slate-800 text-slate-100",
        )}
      >
        {reply && (
          <ReplyQuote authorLabel={reply.authorLabel} preview={reply.preview} />
        )}
        <MessageContent message={message} />
        <div
          className={cn(
            "mt-1 flex items-center gap-1",
            isAgent ? "justify-end" : "justify-start",
          )}
        >
          <span className="text-xs text-white/60">{time}</span>
          {isAgent && <StatusIcon status={message.status} />}
        </div>
      </div>
      {reactions && reactions.length > 0 && onToggleReaction && (
        <MessageReactions
          reactions={reactions}
          currentUserId={currentUserId}
          onToggle={onToggleReaction}
        />
      )}
    </div>
  );
});
