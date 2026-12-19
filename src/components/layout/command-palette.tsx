"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BarChart2,
  Filter,
  GitBranch,
  LayoutDashboard,
  LifeBuoy,
  MessageSquare,
  Plus,
  Radio,
  Search,
  Settings,
  Sparkles,
  Target,
  Users,
  Workflow,
  Zap,
} from "lucide-react";
import { useTranslation } from "@/hooks/use-translation";
import { openHelp } from "@/components/layout/help-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** Event the header search button dispatches to open the palette. */
export const OPEN_COMMAND_PALETTE_EVENT = "wacrm:open-command-palette";

export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));
}

interface PaletteItem {
  id: string;
  labelKey: string;
  /** Extra searchable words (PT + EN) beyond the visible label. */
  keywords: string;
  group: "screens" | "settings" | "actions";
  icon: typeof LayoutDashboard;
  href?: string;
  action?: () => void;
}

const ITEMS: PaletteItem[] = [
  { id: "dashboard", labelKey: "nav.dashboard", keywords: "painel dashboard inicio home", group: "screens", icon: LayoutDashboard, href: "/dashboard" },
  { id: "inbox", labelKey: "nav.inbox", keywords: "caixa entrada inbox conversas mensagens atender chat", group: "screens", icon: MessageSquare, href: "/inbox" },
  { id: "contacts", labelKey: "nav.contacts", keywords: "contatos contacts clientes", group: "screens", icon: Users, href: "/contacts" },
  { id: "pipelines", labelKey: "nav.pipelines", keywords: "funis pipelines vendas negocios deals", group: "screens", icon: GitBranch, href: "/pipelines" },
  { id: "broadcasts", labelKey: "nav.broadcasts", keywords: "transmissoes broadcasts disparo campanha", group: "screens", icon: Radio, href: "/broadcasts" },
  { id: "automations", labelKey: "nav.automations", keywords: "automacoes automations regras gatilho", group: "screens", icon: Zap, href: "/automations" },
  { id: "flows", labelKey: "nav.flows", keywords: "fluxos flows menu conversa guiada", group: "screens", icon: Workflow, href: "/flows" },
  { id: "ai-agent", labelKey: "nav.aiAgent", keywords: "agente ia ai agent inteligencia", group: "screens", icon: Sparkles, href: "/ai-agent" },
  { id: "mensurar", labelKey: "nav.mensurar", keywords: "mensurar atribuicao attribution metricas", group: "screens", icon: BarChart2, href: "/mensurar" },
  { id: "rfm", labelKey: "nav.rfm", keywords: "rfm recompra clientes valor", group: "screens", icon: Target, href: "/rfm" },
  { id: "audiences", labelKey: "nav.audiences", keywords: "publicos audiences segmentos", group: "screens", icon: Filter, href: "/audiences" },
  { id: "settings", labelKey: "nav.settings", keywords: "configuracoes settings ajustes", group: "settings", icon: Settings, href: "/settings" },
  { id: "settings-whatsapp", labelKey: "settings.tabs.whatsapp", keywords: "whatsapp config token numero conectar meta", group: "settings", icon: MessageSquare, href: "/settings?tab=whatsapp" },
  { id: "settings-templates", labelKey: "settings.tabs.templates", keywords: "modelos templates mensagem aprovada", group: "settings", icon: MessageSquare, href: "/settings?tab=templates" },
  { id: "settings-profile", labelKey: "settings.tabs.profile", keywords: "perfil profile conta nome foto", group: "settings", icon: Users, href: "/settings?tab=profile" },
  { id: "settings-appearance", labelKey: "settings.tabs.appearance", keywords: "aparencia appearance tema cor idioma language negocio", group: "settings", icon: Sparkles, href: "/settings?tab=appearance" },
  { id: "settings-meta-ads", labelKey: "settings.tabs.metaAds", keywords: "meta ads anuncios facebook", group: "settings", icon: BarChart2, href: "/settings?tab=meta-ads" },
  { id: "settings-woocommerce", labelKey: "settings.tabs.wooCommerce", keywords: "woocommerce loja pedidos pedidos", group: "settings", icon: Settings, href: "/settings?tab=woocommerce" },
  { id: "settings-ai", labelKey: "settings.tabs.aiAgent", keywords: "agente ia chave api openrouter", group: "settings", icon: Sparkles, href: "/settings?tab=ai-agent" },
  { id: "new-broadcast", labelKey: "commandPalette.newBroadcast", keywords: "nova transmissao disparo criar", group: "actions", icon: Plus, href: "/broadcasts/new" },
  { id: "new-automation", labelKey: "commandPalette.newAutomation", keywords: "nova automacao criar regra", group: "actions", icon: Plus, href: "/automations/new" },
  { id: "new-contact", labelKey: "commandPalette.newContact", keywords: "novo contato criar cliente", group: "actions", icon: Plus, href: "/contacts" },
  { id: "help", labelKey: "commandPalette.openHelp", keywords: "ajuda help duvida suporte como", group: "actions", icon: LifeBuoy, action: () => openHelp() },
];

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Global search / jump-to (F26): Ctrl/⌘+K from anywhere, plus the
 * visible header button. Navigation + settings + quick actions.
 * (Conversation/contact record search needs a deep-link contract the
 * inbox/contacts pages don't expose yet — navigation only for now.)
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { t } = useTranslation();

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setQuery("");
      setActiveIndex(0);
    }
    setOpen(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleOpenChange(!open);
      }
    };
    const onOpen = () => handleOpenChange(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      // Dialog mounts async; focus on next frame.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const results = useMemo(() => {
    const q = normalize(query.trim());
    if (!q) return ITEMS;
    return ITEMS.filter((item) =>
      normalize(`${t(item.labelKey)} ${item.keywords}`).includes(q),
    );
  }, [query, t]);

  const run = (item: PaletteItem) => {
    setOpen(false);
    if (item.action) {
      // Let the palette dialog close before help opens.
      setTimeout(item.action, 50);
    } else if (item.href) {
      router.push(item.href);
    }
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = results[activeIndex];
      if (item) run(item);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="border-slate-700 bg-slate-900 p-0 sm:max-w-lg"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("commandPalette.title")}</DialogTitle>
          <DialogDescription>{t("commandPalette.placeholder")}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 border-b border-slate-800 px-4">
          <Search className="size-4 shrink-0 text-slate-400" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onInputKey}
            placeholder={t("commandPalette.placeholder")}
            aria-label={t("commandPalette.placeholder")}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={
              results[activeIndex]
                ? `command-palette-${results[activeIndex].id}`
                : undefined
            }
            className="h-12 w-full bg-transparent text-sm text-white outline-none placeholder:text-slate-400"
          />
          <kbd className="shrink-0 rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-300">
            Esc
          </kbd>
        </div>
        <ul
          id="command-palette-list"
          role="listbox"
          aria-label={t("commandPalette.title")}
          className="max-h-80 overflow-y-auto p-2"
        >
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-slate-400">
              {t("commandPalette.empty")}
            </li>
          )}
          {results.map((item, index) => {
            const showGroup = results[index - 1]?.group !== item.group;
            const Icon = item.icon;
            return (
              <li key={item.id}>
                {showGroup && (
                  <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    {t(`commandPalette.${item.group}`)}
                  </p>
                )}
                <button
                  type="button"
                  id={`command-palette-${item.id}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => run(item)}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-slate-200",
                    index === activeIndex && "bg-slate-800 text-white",
                  )}
                >
                  <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                  {t(item.labelKey)}
                </button>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
