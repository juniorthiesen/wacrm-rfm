'use client';

import { useState, useEffect, useCallback } from 'react';
import { dedupedTagList } from '@/lib/tags/dedupe';
import { useRouter, useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useTranslation } from '@/hooks/use-translation';
import { toast } from 'sonner';
import type { Contact, Tag, ContactTag } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Search,
  Plus,
  Upload,
  MoreHorizontal,
  Pencil,
  Trash2,
  Loader2,
  Users,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  Tag as TagIcon,
  Megaphone,
  X,
} from 'lucide-react';
import { formatPhone } from '@/lib/contacts/phone';
import { formatNumber } from '@/lib/format';
import { ContactForm } from '@/components/contacts/contact-form';
import { ContactDetailView } from '@/components/contacts/contact-detail-view';
import { ImportModal } from '@/components/contacts/import-modal';

const PAGE_SIZE = 25;

interface ContactWithTags extends Contact {
  tags?: Tag[];
}

export default function ContactsPage() {
  const supabase = createClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t, locale } = useTranslation();
  // Deep-link `?contact=<id>` (busca Cmd+K): abre o detalhe direto,
  // mesmo contrato do `?c=` do inbox. Sem Suspense próprio, como as
  // demais páginas do dashboard que leem searchParams.
  const deepLinkContactId = searchParams.get('contact');

  const [contacts, setContacts] = useState<ContactWithTags[]>([]);
  // Contact id whose conversation is being opened (find-or-create in
  // flight) — drives the per-row spinner.
  const [startingChatId, setStartingChatId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  // Filtro por etiqueta (V5) — origem não existe como coluna em
  // contacts, então não há filtro de origem sem migration.
  const [tagFilter, setTagFilter] = useState('');
  // Seleção em massa (F22): persiste entre páginas da listagem.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkTagId, setBulkTagId] = useState('');
  const [applyingTag, setApplyingTag] = useState(false);
  const [page, setPage] = useState(0);
  const [totalCount, setTotalCount] = useState(0);

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editContact, setEditContact] = useState<Contact | null>(null);
  const [editContactTags, setEditContactTags] = useState<ContactTag[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailContactId, setDetailContactId] = useState<string | null>(null);
  // Último valor de ?contact= já aplicado: abre uma vez por id, sem
  // reabrir quando o usuário fecha o detalhe com o param ainda na URL.
  const [seenDeepLinkContactId, setSeenDeepLinkContactId] =
    useState<string | null>(null);
  if (deepLinkContactId !== seenDeepLinkContactId) {
    setSeenDeepLinkContactId(deepLinkContactId);
    if (deepLinkContactId) {
      setDetailContactId(deepLinkContactId);
      setDetailOpen(true);
    }
  }
  const [importOpen, setImportOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Contact | null>(null);
  const [deleting, setDeleting] = useState(false);

  // All tags for display
  const [tagsMap, setTagsMap] = useState<Record<string, Tag>>({});

  const fetchTags = useCallback(async () => {
    const { data } = await supabase.from('tags').select('*');
    if (data) {
      const map: Record<string, Tag> = {};
      data.forEach((t) => (map[t.id] = t));
      setTagsMap(map);
    }
  }, [supabase]);

  const fetchContacts = useCallback(async () => {
    setLoading(true);

    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    // Filtro por etiqueta: resolve os ids em contact_tags primeiro
    // (sem migration; a tabela já existe).
    let tagContactIds: string[] | null = null;
    if (tagFilter) {
      const { data: ctRows } = await supabase
        .from('contact_tags')
        .select('contact_id')
        .eq('tag_id', tagFilter);
      tagContactIds = [...new Set((ctRows ?? []).map((r) => r.contact_id))];
      if (tagContactIds.length === 0) {
        setContacts([]);
        setTotalCount(0);
        setLoading(false);
        return;
      }
    }

    let query = supabase
      .from('contacts')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (tagContactIds) {
      query = query.in('id', tagContactIds);
    }

    if (search.trim()) {
      const term = `%${search.trim()}%`;
      query = query.or(`name.ilike.${term},phone.ilike.${term},email.ilike.${term}`);
    }

    const { data, count, error } = await query;

    if (error) {
      toast.error('Falha ao carregar contatos');
      setLoading(false);
      return;
    }

    setTotalCount(count ?? 0);

    if (!data || data.length === 0) {
      setContacts([]);
      setLoading(false);
      return;
    }

    // Fetch tags for these contacts
    const contactIds = data.map((c) => c.id);
    const { data: contactTags } = await supabase
      .from('contact_tags')
      .select('contact_id, tag_id')
      .in('contact_id', contactIds);

    const tagsByContact: Record<string, string[]> = {};
    contactTags?.forEach((ct) => {
      if (!tagsByContact[ct.contact_id]) tagsByContact[ct.contact_id] = [];
      tagsByContact[ct.contact_id].push(ct.tag_id);
    });

    const enriched: ContactWithTags[] = data.map((c) => ({
      ...c,
      tags: (tagsByContact[c.id] ?? [])
        .map((tid) => tagsMap[tid])
        .filter(Boolean),
    }));

    setContacts(enriched);
    setLoading(false);
  }, [supabase, page, search, tagsMap, tagFilter]);

  // Load-once-on-mount-ish data fetches. Each setter inside runs
  // inside an async promise completion (Supabase await), not
  // synchronously in the effect body, so the cascade the lint rule
  // warns about doesn't apply here.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchTags();
  }, [fetchTags]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchContacts();
  }, [fetchContacts]);

  function openAddForm() {
    setEditContact(null);
    setEditContactTags([]);
    setFormOpen(true);
  }

  async function openEditForm(contact: Contact) {
    const { data } = await supabase
      .from('contact_tags')
      .select('*')
      .eq('contact_id', contact.id);
    setEditContact(contact);
    setEditContactTags(data ?? []);
    setFormOpen(true);
  }

  function openDetail(contactId: string) {
    setDetailContactId(contactId);
    setDetailOpen(true);
  }

  function handleDetailOpenChange(next: boolean) {
    setDetailOpen(next);
    if (!next && deepLinkContactId) {
      // Limpa o ?contact= ao fechar: refresh não reabre o detalhe e
      // buscar o mesmo contato no Cmd+K volta a abrir (URL muda).
      setSeenDeepLinkContactId(null);
      router.replace('/contacts', { scroll: false });
    }
  }

  // Open (or create) the contact's inbox thread and jump to it. The
  // composer there enforces the 24h-window rule — free text when open,
  // template picker when expired — so nothing extra is needed here.
  async function startConversation(contactId: string) {
    setStartingChatId(contactId);
    try {
      const res = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contact_id: contactId }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? t('contacts.startConversationError'));
        return;
      }
      router.push(`/inbox?c=${json.conversation_id}`);
    } catch {
      toast.error(t('contacts.startConversationError'));
    } finally {
      setStartingChatId(null);
    }
  }

  function confirmDelete(contact: Contact) {
    setDeleteTarget(contact);
    setDeleteConfirmOpen(true);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);

    const { error } = await supabase
      .from('contacts')
      .delete()
      .eq('id', deleteTarget.id);

    if (error) {
      toast.error('Falha ao excluir contato');
    } else {
      toast.success('Contato excluído');
      fetchContacts();
    }

    setDeleting(false);
    setDeleteConfirmOpen(false);
    setDeleteTarget(null);
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // F22 — etiqueta em massa. UNIQUE(contact_id, tag_id) permite
  // upsert ignorando quem já tem a etiqueta.
  async function applyBulkTag() {
    if (!bulkTagId || selectedIds.size === 0) return;
    setApplyingTag(true);
    const rows = [...selectedIds].map((contact_id) => ({
      contact_id,
      tag_id: bulkTagId,
    }));
    const { error } = await supabase
      .from('contact_tags')
      .upsert(rows, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });
    setApplyingTag(false);
    if (error) {
      toast.error('Falha ao aplicar a etiqueta');
      return;
    }
    toast.success(
      `Etiqueta aplicada a ${selectedIds.size} contato(s)`,
    );
    setSelectedIds(new Set());
    fetchContacts();
  }

  // F22 — disparo a partir da seleção: o wizard de broadcasts já
  // aceita audiência via sessionStorage (?retarget=chave com
  // { contacts, label }), o mesmo caminho do retargeting.
  async function createBroadcastFromSelection() {
    const { data, error } = await supabase
      .from('contacts')
      .select('phone, name')
      .in('id', [...selectedIds]);
    if (error || !data) {
      toast.error('Falha ao carregar os contatos selecionados');
      return;
    }
    const withPhone = data.filter((c) => c.phone);
    if (withPhone.length === 0) {
      toast.error('Nenhum contato selecionado tem telefone');
      return;
    }
    const key = `retarget_${Date.now()}`;
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({
          contacts: withPhone.map((c) => ({
            phone: c.phone,
            name: c.name ?? undefined,
          })),
          label: `Seleção de contatos (${formatNumber(withPhone.length, { locale })})`,
        }),
      );
    } catch {
      toast.error('Não foi possível preparar a audiência do disparo');
      return;
    }
    router.push(`/broadcasts/new?retarget=${key}`);
  }

  const totalPages = Math.ceil(totalCount / PAGE_SIZE);
  // V5: coluna Empresa só aparece se alguém da página tiver empresa.
  const showCompany = contacts.some((c) => c.company?.trim());
  const columnCount = showCompany ? 8 : 7;
  const allPageSelected =
    contacts.length > 0 && contacts.every((c) => selectedIds.has(c.id));
  const hasNext = page < totalPages - 1;
  const hasPrev = page > 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">{t("contacts.title")}</h1>
          <p className="text-sm text-slate-400 mt-1">
            {t("contacts.subtitle")} {totalCount > 0 && `${formatNumber(totalCount, { locale })} ${t("contacts.title").toLowerCase()}.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => setImportOpen(true)}
            className="border-slate-700 text-slate-300 hover:bg-slate-800"
          >
            <Upload className="size-4" />
            {t("contacts.importCsv")}
          </Button>
          <Button
            onClick={openAddForm}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            <Plus className="size-4" />
            {t("contacts.addContact")}
          </Button>
        </div>
      </div>

      {/* Search + filtro por etiqueta */}
      <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full max-w-sm">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-slate-500" />
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            // Reset pagination when the query changes — the result
            // set shrinks/grows, page N may no longer be valid.
            setPage(0);
          }}
          placeholder={t("contacts.searchPlaceholder")}
          className="pl-8 bg-slate-900 border-slate-700 text-white placeholder:text-slate-500"
        />
      </div>
      <label className="sr-only" htmlFor="contacts-tag-filter">
        Filtrar por etiqueta
      </label>
      <select
        id="contacts-tag-filter"
        value={tagFilter}
        onChange={(e) => {
          setTagFilter(e.target.value);
          setPage(0);
        }}
        className="h-10 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-200 focus:border-primary focus:outline-none"
      >
        <option value="">Todas as etiquetas</option>
        {dedupedTagList(Object.values(tagsMap).sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '')))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tag.name}
            </option>
          ))}
      </select>
      {(search || tagFilter) && (
        <Button
          variant="ghost"
          size="sm"
          className="h-10 text-slate-400 hover:bg-slate-800 hover:text-white"
          onClick={() => {
            setSearch('');
            setTagFilter('');
            setPage(0);
          }}
        >
          <X className="size-4" />
          Limpar filtros
        </Button>
      )}
      </div>

      {/* Barra de seleção em massa (F22) */}
      {selectedIds.size > 0 && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2"
          role="region"
          aria-label="Ações para os contatos selecionados"
        >
          <span className="text-sm font-medium text-white">
            {selectedIds.size} contato(s) selecionado(s)
          </span>
          <label className="sr-only" htmlFor="contacts-bulk-tag">
            Etiqueta para aplicar em massa
          </label>
          <select
            id="contacts-bulk-tag"
            value={bulkTagId}
            onChange={(e) => setBulkTagId(e.target.value)}
            className="h-10 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-200 focus:border-primary focus:outline-none"
          >
            <option value="">Escolher etiqueta…</option>
            {dedupedTagList(Object.values(tagsMap).sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '')))
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
          </select>
          <Button
            size="sm"
            className="h-10 bg-primary text-primary-foreground hover:bg-primary/90"
            disabled={!bulkTagId || applyingTag}
            onClick={applyBulkTag}
          >
            {applyingTag ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <TagIcon className="size-4" />
            )}
            Aplicar etiqueta
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-10 border-slate-600 text-slate-100 hover:bg-slate-800"
            onClick={createBroadcastFromSelection}
          >
            <Megaphone className="size-4" />
            Criar disparo
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-10 text-slate-300 hover:bg-slate-800 hover:text-white"
            onClick={() => setSelectedIds(new Set())}
          >
            Limpar seleção
          </Button>
        </div>
      )}

      {/* Table */}
      <div className="rounded-lg border border-slate-800 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-slate-800 hover:bg-transparent">
              <TableHead className="w-12 text-slate-400">
                <label className="flex h-10 w-10 cursor-pointer items-center justify-center">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    aria-label="Selecionar todos os contatos desta página"
                    checked={allPageSelected}
                    onChange={(e) => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        contacts.forEach((c) => {
                          if (e.target.checked) next.add(c.id);
                          else next.delete(c.id);
                        });
                        return next;
                      });
                    }}
                  />
                </label>
              </TableHead>
              <TableHead className="text-slate-400">{t("contacts.nameCol")}</TableHead>
              <TableHead className="text-slate-400">{t("contacts.phoneCol")}</TableHead>
              <TableHead className="text-slate-400 hidden md:table-cell">{t("contacts.emailCol")}</TableHead>
              {showCompany && (
                <TableHead className="text-slate-400 hidden lg:table-cell">{t("contacts.companyCol")}</TableHead>
              )}
              <TableHead className="text-slate-400 hidden md:table-cell">{t("contacts.tagsCol")}</TableHead>
              <TableHead className="text-slate-400 hidden lg:table-cell">{t("contacts.createdCol")}</TableHead>
              <TableHead className="text-slate-400 w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow className="border-slate-800">
                <TableCell colSpan={columnCount} className="text-center py-12">
                  <div className="flex flex-col items-center gap-2">
                    <Loader2 className="size-6 animate-spin text-primary" />
                    <p className="text-sm text-slate-500">{t("common.loading")}</p>
                  </div>
                </TableCell>
              </TableRow>
            ) : contacts.length === 0 ? (
              <TableRow className="border-slate-800">
                <TableCell colSpan={columnCount} className="text-center py-12">
                  <div className="flex flex-col items-center gap-2">
                    <Users className="size-8 text-slate-600" />
                    <p className="text-sm text-slate-500">
                      {search || tagFilter
                        ? 'Nenhum contato encontrado para esse filtro.'
                        : 'Nenhum contato ainda. Adicione o primeiro ou importe um CSV.'}
                    </p>
                    {!search && !tagFilter && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={openAddForm}
                        className="mt-2 border-slate-700 text-slate-300 hover:bg-slate-800"
                      >
                        <Plus className="size-3.5" />
                        {t("contacts.addContact")}
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              contacts.map((contact) => (
                <TableRow
                  key={contact.id}
                  className="border-slate-800 hover:bg-slate-900/50 cursor-pointer"
                  onClick={() => openDetail(contact.id)}
                >
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <label className="flex h-10 w-10 cursor-pointer items-center justify-center">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        aria-label={`Selecionar ${contact.name || formatPhone(contact.phone) || 'contato'}`}
                        checked={selectedIds.has(contact.id)}
                        onChange={(e) =>
                          toggleSelected(contact.id, e.target.checked)
                        }
                      />
                    </label>
                  </TableCell>
                  <TableCell className="text-white font-medium">
                    {contact.name || <span className="text-slate-500 italic">Sem nome</span>}
                  </TableCell>
                  <TableCell className="text-slate-300 text-sm tabular-nums whitespace-nowrap">
                    {formatPhone(contact.phone) || <span className="text-slate-600">-</span>}
                  </TableCell>
                  <TableCell className="text-slate-400 hidden md:table-cell text-sm">
                    {contact.email || <span className="text-slate-600">-</span>}
                  </TableCell>
                  {showCompany && (
                    <TableCell className="text-slate-400 hidden lg:table-cell text-sm">
                      {contact.company || <span className="text-slate-600">-</span>}
                    </TableCell>
                  )}
                  <TableCell className="hidden md:table-cell">
                    <div className="flex flex-wrap gap-1">
                      {contact.tags && contact.tags.length > 0 ? (
                        contact.tags.slice(0, 3).map((tag) => (
                          <span
                             key={tag.id}
                             className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium"
                             style={{
                               backgroundColor: tag.color + '20',
                               color: tag.color,
                             }}
                          >
                            {tag.name}
                          </span>
                        ))
                      ) : (
                        <span className="text-slate-600 text-xs">-</span>
                      )}
                      {contact.tags && contact.tags.length > 3 && (
                        <span className="text-xs text-slate-500">
                          +{contact.tags.length - 3}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-slate-500 text-xs hidden lg:table-cell">
                    {new Date(contact.created_at).toLocaleDateString(locale === 'pt-BR' ? 'pt-BR' : 'en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10 text-slate-400 hover:text-primary"
                      aria-label={`${t('contacts.startConversation')}: ${contact.name || formatPhone(contact.phone)}`}
                      title={t('contacts.startConversation')}
                      disabled={startingChatId === contact.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        startConversation(contact.id);
                      }}
                    >
                      {startingChatId === contact.id ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <MessageSquare className="size-4" />
                      )}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-10 w-10 text-slate-400 hover:text-white"
                            aria-label={`Ações de ${contact.name || formatPhone(contact.phone) || 'contato'}`}
                            onClick={(e) => e.stopPropagation()}
                          />
                        }
                      >
                        <MoreHorizontal className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="bg-slate-900 border-slate-700"
                      >
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditForm(contact);
                          }}
                          className="text-slate-300 focus:bg-slate-800 focus:text-white"
                        >
                          <Pencil className="size-4" />
                          {t("common.edit")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator className="bg-slate-700" />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={(e) => {
                            e.stopPropagation();
                            confirmDelete(contact);
                          }}
                        >
                          <Trash2 className="size-4" />
                          {t("common.delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            Mostrando {formatNumber(page * PAGE_SIZE + 1, { locale })}-
            {formatNumber(Math.min((page + 1) * PAGE_SIZE, totalCount), { locale })} de{' '}
            {formatNumber(totalCount, { locale })}
          </p>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              aria-label="Página anterior"
              disabled={!hasPrev}
              onClick={() => setPage((p) => p - 1)}
              className="h-10 w-10 border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-xs text-slate-400 px-2">
              {formatNumber(page + 1, { locale })} / {formatNumber(totalPages, { locale })}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label="Próxima página"
              disabled={!hasNext}
              onClick={() => setPage((p) => p + 1)}
              className="h-10 w-10 border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Contact Form Dialog */}
      <ContactForm
        open={formOpen}
        onOpenChange={setFormOpen}
        contact={editContact}
        contactTags={editContactTags}
        onSaved={() => {
          fetchContacts();
          fetchTags();
        }}
      />

      {/* Contact Detail Sheet */}
      <ContactDetailView
        open={detailOpen}
        onOpenChange={handleDetailOpenChange}
        contactId={detailContactId}
        onUpdated={fetchContacts}
      />

      {/* Import Modal */}
      <ImportModal
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={fetchContacts}
      />

      {/* Delete Confirmation */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="bg-slate-900 border-slate-700 text-slate-200 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-white">{t("common.delete")}</DialogTitle>
            <DialogDescription className="text-slate-400">
              Tem certeza que quer excluir{' '}
              <span className="text-slate-200 font-medium">
                {deleteTarget?.name || formatPhone(deleteTarget?.phone)}
              </span>
              ? Essa ação não pode ser desfeita.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="bg-slate-900 border-slate-700">
            <Button
              variant="outline"
              onClick={() => setDeleteConfirmOpen(false)}
              className="border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting && <Loader2 className="size-4 animate-spin" />}
              {t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
