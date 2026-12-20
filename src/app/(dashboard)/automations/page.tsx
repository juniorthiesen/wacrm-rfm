"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import {
  Zap,
  Plus,
  MoreVertical,
  Copy,
  Pencil,
  Trash2,
  FileText,
  MessageCircle,
  Clock,
  Users,
  PhoneCall,
  Tag,
  Loader2,
  ShoppingCart,
  Link2,
  Search,
} from "lucide-react"
import { Input } from "@/components/ui/input"

import { createClient } from "@/lib/supabase/client"
import { useTranslation } from "@/hooks/use-translation"
import type { Automation } from "@/types"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { type TemplateSlug } from "@/lib/automations/templates"
import { triggerMeta } from "@/lib/automations/trigger-meta"
import { cn } from "@/lib/utils"
import { formatNumber } from "@/lib/format"

const TEMPLATE_ORDER: TemplateSlug[] = [
  "welcome_message",
  "out_of_office",
  "lead_qualifier",
  "follow_up_reminder",
  "promo_offer_follow_up",
  "reativacao_90_dias",
  "carrinho_abandonado_email",
  "link_magico_email",
]

const TEMPLATE_ICON: Record<TemplateSlug, typeof Zap> = {
  welcome_message: MessageCircle,
  out_of_office: Clock,
  lead_qualifier: Users,
  follow_up_reminder: PhoneCall,
  promo_offer_follow_up: Tag,
  reativacao_90_dias: Clock,
  carrinho_abandonado_email: ShoppingCart,
  link_magico_email: Link2,
}

export default function AutomationsPage() {
  const router = useRouter()
  const { t } = useTranslation()
  const [automations, setAutomations] = useState<Automation[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Automation | null>(null)
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all")
  const [deleting, setDeleting] = useState(false)

  async function load() {
    try {
      const supabase = createClient()
      const { data, error: fetchErr } = await supabase
        .from("automations")
        .select("*")
        .order("created_at", { ascending: false })
      if (fetchErr) throw fetchErr
      setAutomations((data ?? []) as Automation[])
    } catch (err) {
      setError("Falha ao carregar as automações. Tente de novo.")
    }
  }

  useEffect(() => {
    load()
  }, [])

  async function toggleActive(a: Automation, next: boolean) {
    // Optimistic flip so the switch feels instant.
    setAutomations((prev) =>
      prev?.map((x) => (x.id === a.id ? { ...x, is_active: next } : x)) ?? prev,
    )
    const res = await fetch(`/api/automations/${a.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ is_active: next }),
    })
    if (!res.ok) {
      // Roll back on error.
      setAutomations((prev) =>
        prev?.map((x) => (x.id === a.id ? { ...x, is_active: !next } : x)) ?? prev,
      )
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? "Falha ao atualizar")
      return
    }
    toast.success(next ? "Automação ativada" : "Automação desativada")
  }

  async function duplicate(a: Automation) {
    const res = await fetch(`/api/automations/${a.id}/duplicate`, { method: "POST" })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? "Falha ao duplicar")
      return
    }
    toast.success("Automação duplicada")
    load()
  }

  async function confirmDelete() {
    if (!pendingDelete) return
    setDeleting(true)
    const res = await fetch(`/api/automations/${pendingDelete.id}`, { method: "DELETE" })
    setDeleting(false)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? "Falha ao excluir")
      return
    }
    toast.success("Automação excluída")
    setPendingDelete(null)
    load()
  }

  async function startFromTemplate(slug: TemplateSlug) {
    router.push(`/automations/new?template=${slug}`)
  }

  if (error) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-red-400">{error}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          Tentar de novo
        </Button>
      </div>
    )
  }

  if (automations === null) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  const showTemplates = automations.length < 3 && !search.trim()
  const filtered = automations.filter((a) => {
    if (statusFilter === "active" && !a.is_active) return false
    if (statusFilter === "inactive" && a.is_active) return false
    const q = search.trim().toLowerCase()
    return (
      !q ||
      a.name.toLowerCase().includes(q) ||
      (a.description ?? "").toLowerCase().includes(q)
    )
  })

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">{t("automations.title")}</h1>
          <p className="mt-1 text-sm text-slate-400">
            {t("automations.subtitle")}
          </p>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            Automação reage a um gatilho e executa passos sozinha. Para
            conversa com menu e respostas do cliente, use{" "}
            <strong className="text-slate-300">Fluxos</strong>; para
            atendimento com IA, o{" "}
            <strong className="text-slate-300">Agente IA</strong>.
          </p>
        </div>
        <Button
          onClick={() => router.push("/automations/new")}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          {t("automations.newAutomation")}
        </Button>
      </div>

      {automations.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-sm">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar automação pelo nome…"
              aria-label="Buscar automações"
              className="border-slate-700 bg-slate-900 pl-8 text-white placeholder:text-slate-500"
            />
          </div>
          <label className="sr-only" htmlFor="automations-status-filter">
            Filtrar por status
          </label>
          <select
            id="automations-status-filter"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as typeof statusFilter)
            }
            className="h-10 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-200 focus:border-primary focus:outline-none"
          >
            <option value="all">Todas</option>
            <option value="active">Ativas</option>
            <option value="inactive">Desativadas</option>
          </select>
        </div>
      )}

      {showTemplates && (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-slate-300">{t("automations.quickStartTemplates")}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {TEMPLATE_ORDER.map((slug) => {
              const Icon = TEMPLATE_ICON[slug]
              return (
                <button
                  key={slug}
                  onClick={() => startFromTemplate(slug)}
                  className="group flex flex-col items-start rounded-xl border border-slate-800 bg-slate-900 p-4 text-left transition-colors hover:border-primary/50 hover:bg-slate-900/80"
                >
                  <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary group-hover:bg-primary/15">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="text-sm font-semibold text-white">{t(`automations.templates.${slug}.name`)}</div>
                  <p className="mt-1 text-xs text-slate-400">{t(`automations.templates.${slug}.description`)}</p>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {automations.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <Zap className="h-6 w-6 text-primary" />
          </div>
          <p className="mt-3 text-sm font-medium text-white">
            Nenhuma automação ainda
          </p>
          <p className="mt-1 max-w-md text-sm text-slate-400">
            Comece por um modelo acima — boas-vindas, fora do horário,
            reativação de quem sumiu — ou crie uma do zero a partir de um
            gatilho, como palavra-chave ou novo contato.
          </p>
          <Button
            onClick={() => router.push("/automations/new")}
            className="mt-4 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Plus className="h-4 w-4" />
            {t("automations.newAutomation")}
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
          <p className="text-sm text-slate-300">
            Nenhuma automação encontrada para esse filtro.
          </p>
          <Button
            variant="ghost"
            className="mt-2 text-slate-300 hover:bg-slate-800"
            onClick={() => {
              setSearch("")
              setStatusFilter("all")
            }}
          >
            Limpar filtros
          </Button>
        </div>
      ) : (
        <ul className="space-y-3">
          {filtered.map((a) => (
            <AutomationCard
              key={a.id}
              automation={a}
              onToggle={(next) => toggleActive(a, next)}
              onEdit={() => router.push(`/automations/${a.id}/edit`)}
              onDuplicate={() => duplicate(a)}
              onLogs={() => router.push(`/automations/${a.id}/logs`)}
              onDelete={() => setPendingDelete(a)}
            />
          ))}
        </ul>
      )}

      <Dialog open={!!pendingDelete} onOpenChange={(v) => !v && setPendingDelete(null)}>
        <DialogContent className="bg-slate-900 border-slate-700">
          <DialogHeader>
            <DialogTitle className="text-white">{t("common.delete")}</DialogTitle>
            <DialogDescription className="text-slate-400">
              Isso remove de vez{" "}
              <span className="text-white">{pendingDelete?.name}</span> e o
              histórico de execuções dela. Não dá para desfazer.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setPendingDelete(null)}
              disabled={deleting}
              className="text-slate-300 hover:bg-slate-800"
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDelete}
              disabled={deleting}
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function AutomationCard({
  automation,
  onToggle,
  onEdit,
  onDuplicate,
  onLogs,
  onDelete,
}: {
  automation: Automation
  onToggle: (next: boolean) => void
  onEdit: () => void
  onDuplicate: () => void
  onLogs: () => void
  onDelete: () => void
}) {
  const meta = triggerMeta(automation.trigger_type)
  const { t, locale } = useTranslation()

  return (
    <li className="rounded-xl border border-slate-800 bg-slate-900 transition-colors hover:border-slate-700">
      <div className="flex items-center gap-4 p-4">
        <div
          className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10"
          aria-hidden
        >
          <Zap className="h-5 w-5 text-primary" />
        </div>

        <button
          type="button"
          onClick={onEdit}
          className="min-w-0 flex-1 text-left"
        >
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-white">
              {automation.name}
            </span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
                automation.is_active
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-slate-700 bg-slate-800 text-slate-400",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  automation.is_active ? "bg-primary" : "bg-slate-500",
                )}
              />
              {automation.is_active ? "Ativa" : "Desativada"}
            </span>
          </div>
          {automation.description && (
            <p className="mt-0.5 truncate text-xs text-slate-400">{automation.description}</p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                meta.pillClass,
              )}
            >
              {t(`automations.triggerOptions.${automation.trigger_type}`)}
            </span>
            <span className="tabular-nums">
              {formatNumber(automation.execution_count, { locale })}{" "}
              {automation.execution_count === 1 ? "execução" : "execuções"}
            </span>
          </div>
        </button>

        <div className="flex items-center gap-3">
          <Switch
            checked={automation.is_active}
            onCheckedChange={(v) => onToggle(!!v)}
            aria-label={automation.is_active ? `Desativar ${automation.name}` : `Ativar ${automation.name}`}
          />

          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Ações de ${automation.name}`}
              className="inline-flex h-10 w-10 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white data-[popup-open]:bg-slate-800"
            >
              <MoreVertical className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-slate-900 border-slate-700">
              <DropdownMenuItem onClick={onEdit} className="text-slate-300 focus:bg-slate-800 focus:text-white">
                <Pencil className="h-4 w-4 mr-2" />
                {t("common.edit")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onDuplicate} className="text-slate-300 focus:bg-slate-800 focus:text-white">
                <Copy className="h-4 w-4 mr-2" />
                Duplicar
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onLogs} className="text-slate-300 focus:bg-slate-800 focus:text-white">
                <FileText className="h-4 w-4 mr-2" />
                Execuções
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-slate-800" />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 className="h-4 w-4 mr-2" />
                {t("common.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </li>
  )
}
