"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BarChart2,
  Filter,
  GitBranch,
  LayoutDashboard,
  LifeBuoy,
  Loader2,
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
import { createClient } from "@/lib/supabase/client";
import {
  buildContactSearchTerms,
  buildRecordResults,
  isSearchableRecordQuery,
  mergeContactRows,
  normalizeRecordQuery,
  RECORD_SEARCH_CONTACT_LOOKUP_LIMIT,
  RECORD_SEARCH_CONVERSATION_FETCH_LIMIT,
  RECORD_SEARCH_DEBOUNCE_MS,
  type RecordSearchConversation,
  type RecordSearchGroup,
  type RecordSearchResult,
} from "@/lib/search/record-search";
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
 * Linha única da lista, seja registro (conversa/contato) ou tela/
 * ação — teclado e aria-activedescendant andam sobre esta lista na
 * ordem exibida.
 */
interface PaletteResult {
  id: string;
  group: RecordSearchGroup | PaletteItem["group"];
  label: string;
  sublabel?: string;
  icon: typeof LayoutDashboard;
  href?: string;
  action?: () => void;
}

const NO_RECORD_RESULTS: RecordSearchResult[] = [];

/**
 * Global search / jump-to (F26): Ctrl/⌘+K from anywhere, plus the
 * visible header button. A partir de 2 caracteres busca também
 * registros — conversas (`/inbox?c=<id>`) e contatos
 * (`/contacts?contact=<id>`) — agrupados antes das telas/ações.
 * Falha na busca de registros é silenciosa: a navegação continua.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  // Resultados de registro etiquetados com o termo que os gerou:
  // termo diferente do atual = resultado velho, não exibe (nem deixa
  // o Enter cair num registro de outra busca).
  const [recordSearch, setRecordSearch] = useState<{
    query: string;
    results: RecordSearchResult[];
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { t, locale } = useTranslation();

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setQuery("");
      setActiveIndex(0);
      setRecordSearch(null);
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

  // Busca de registros com debounce. Contatos por nome/telefone em
  // queries separadas (sem .or() interpolado) e conversas pelos
  // contact_id encontrados, recentes primeiro. RLS owner protege.
  useEffect(() => {
    if (!open || !isSearchableRecordQuery(query)) return;
    const searchedQuery = normalizeRecordQuery(query);
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const supabase = createClient();
        const terms = buildContactSearchTerms(searchedQuery);
        const contactQuery = (column: "name" | "phone", pattern: string) =>
          supabase
            .from("contacts")
            .select("id, name, phone")
            .ilike(column, pattern)
            .order("name", { ascending: true, nullsFirst: false })
            .limit(RECORD_SEARCH_CONTACT_LOOKUP_LIMIT);
        const [nameRes, phoneRes] = await Promise.all([
          contactQuery("name", terms.namePattern),
          terms.phonePattern
            ? contactQuery("phone", terms.phonePattern)
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (nameRes.error) throw nameRes.error;
        if (phoneRes.error) throw phoneRes.error;
        const contacts = mergeContactRows(
          nameRes.data ?? [],
          phoneRes.data ?? [],
        );

        let conversations: RecordSearchConversation[] = [];
        if (contacts.length > 0) {
          const { data, error } = await supabase
            .from("conversations")
            .select("id, contact_id, last_message_text, last_message_at")
            .in(
              "contact_id",
              contacts.map((c) => c.id),
            )
            // Arquivadas não estão na lista do inbox — o deep-link
            // ?c= não abriria nada.
            .is("archived_at", null)
            .order("last_message_at", {
              ascending: false,
              nullsFirst: false,
            })
            .limit(RECORD_SEARCH_CONVERSATION_FETCH_LIMIT);
          if (error) throw error;
          conversations = data ?? [];
        }

        if (!cancelled) {
          setRecordSearch({
            query: searchedQuery,
            results: buildRecordResults(contacts, conversations, undefined, locale),
          });
        }
      } catch {
        // Erro silencioso: sem registros, telas/ações seguem usáveis.
        if (!cancelled) {
          setRecordSearch({ query: searchedQuery, results: [] });
        }
      }
    }, RECORD_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, locale]);

  const trimmedQuery = normalizeRecordQuery(query);
  const recordResults =
    recordSearch?.query === trimmedQuery
      ? recordSearch.results
      : NO_RECORD_RESULTS;
  const searchingRecords =
    open &&
    isSearchableRecordQuery(query) &&
    recordSearch?.query !== trimmedQuery;

  const results = useMemo<PaletteResult[]>(() => {
    const q = normalize(query.trim());
    const navItems = q
      ? ITEMS.filter((item) =>
          normalize(`${t(item.labelKey)} ${item.keywords}`).includes(q),
        )
      : ITEMS;
    return [
      ...recordResults.map(
        (record): PaletteResult => ({
          id: record.id,
          group: record.group,
          label: record.label,
          sublabel: record.sublabel || undefined,
          icon: record.group === "conversations" ? MessageSquare : Users,
          href: record.href,
        }),
      ),
      ...navItems.map(
        (item): PaletteResult => ({
          id: item.id,
          group: item.group,
          label: t(item.labelKey),
          icon: item.icon,
          href: item.href,
          action: item.action,
        }),
      ),
    ];
  }, [query, t, recordResults]);

  // A lista muda de tamanho quando os registros chegam; o índice
  // ativo nunca pode apontar pra fora dela.
  const clampedActiveIndex =
    results.length === 0
      ? 0
      : Math.min(activeIndex, results.length - 1);

  const run = (item: PaletteResult) => {
    setOpen(false);
    if (item.action) {
      // Let the palette dialog close before help opens.
      setTimeout(item.action, 50);
    } else if (item.href) {
      router.push(item.href);
    }
  };

  const moveActive = (next: number) => {
    if (results.length === 0) return;
    const clamped = Math.max(0, Math.min(next, results.length - 1));
    setActiveIndex(clamped);
    const id = results[clamped]?.id;
    if (id) {
      requestAnimationFrame(() =>
        document
          .getElementById(`command-palette-${id}`)
          ?.scrollIntoView({ block: "nearest" }),
      );
    }
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveActive(clampedActiveIndex + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveActive(clampedActiveIndex - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = results[clampedActiveIndex];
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
              results[clampedActiveIndex]
                ? `command-palette-${results[clampedActiveIndex].id}`
                : undefined
            }
            className="h-12 w-full bg-transparent text-sm text-white outline-none placeholder:text-slate-400"
          />
          <kbd className="shrink-0 rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-300">
            Esc
          </kbd>
        </div>
        {searchingRecords && (
          <p
            role="status"
            className="flex items-center gap-2 px-4 pt-3 text-sm text-slate-400"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t("commandPalette.searching")}
          </p>
        )}
        <ul
          id="command-palette-list"
          role="listbox"
          aria-label={t("commandPalette.title")}
          className="max-h-80 overflow-y-auto p-2"
        >
          {results.length === 0 && !searchingRecords && (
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
                  aria-selected={index === clampedActiveIndex}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => run(item)}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-slate-200",
                    index === clampedActiveIndex && "bg-slate-800 text-white",
                  )}
                >
                  <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate">{item.label}</span>
                    {item.sublabel && (
                      <span className="block truncate text-xs text-slate-400">
                        {item.sublabel}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
