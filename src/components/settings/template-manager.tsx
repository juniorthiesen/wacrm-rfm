'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Plus, Trash2, Loader2, RefreshCw, Send, Pencil } from 'lucide-react';
import { hasVariableAtBounds } from '@/lib/whatsapp/template-name';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useTranslation } from '@/hooks/use-translation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { MessageTemplate } from '@/types';
import { ConfirmDialog } from '@/components/settings/confirm-dialog';
import { PanelLoading } from '@/components/settings/panel-loading';

const CATEGORIES = ['Marketing', 'Utility', 'Authentication'] as const;
const HEADER_TYPES = ['text', 'image', 'video', 'document'] as const;

/**
 * Meta rejects BODY components that contain {{n}} variables but no
 * `example.body_text` — "o componente do tipo BODY não contém o(s)
 * campo(s) esperado(s) (example)". Derive a plausible example set from
 * the highest variable index in the body so every Draft is submittable
 * without the operator having to hand-craft examples.
 */
function buildBodyExample(bodyText: string): { body_text: string[][] } | null {
  const matches = bodyText.match(/\{\{\s*(\d+)\s*\}\}/g);
  if (!matches || matches.length === 0) return null;
  const count = Math.max(...matches.map((m) => Number(m.replace(/\D/g, ''))));
  const pool = ['Maria', '12345', 'ANIVER10', 'exemplo'];
  const values = Array.from({ length: count }, (_, i) => pool[i % pool.length]);
  return { body_text: [values] };
}

const categoryColors: Record<string, string> = {
  Marketing: 'bg-purple-600/20 text-purple-400 border-purple-600/30',
  Utility: 'bg-blue-600/20 text-blue-400 border-blue-600/30',
  Authentication: 'bg-amber-600/20 text-amber-400 border-amber-600/30',
};

const statusColors: Record<string, string> = {
  Draft: 'bg-slate-600/20 text-slate-400 border-slate-600/30',
  Pending: 'bg-yellow-600/20 text-yellow-400 border-yellow-600/30',
  Approved: 'bg-primary/20 text-primary border-primary/30',
  Rejected: 'bg-red-600/20 text-red-400 border-red-600/30',
};

interface TemplateFormData {
  name: string;
  category: MessageTemplate['category'];
  language: string;
  body_text: string;
  header_type: string;
  footer_text: string;
}

// Meta's language codes are exact — "pt_BR" and "pt_PT" are distinct and
// a template approved under one will be rejected if you send with the
// other (Graph API error #132001). This fork defaults to pt_BR (F3);
// the field stays editable for templates approved in other languages.
const DEFAULT_TEMPLATE_LANGUAGE = 'pt_BR';
const emptyForm: TemplateFormData = {
  name: '',
  category: 'Marketing',
  language: DEFAULT_TEMPLATE_LANGUAGE,
  body_text: '',
  header_type: '',
  footer_text: '',
};

// Common Meta template language codes. The field still accepts any
// string — this just offers autocomplete for the usual suspects. Full
// list: https://developers.facebook.com/docs/whatsapp/api/messages/message-templates#supported-languages
const COMMON_LANGUAGE_CODES = [
  'pt_BR',
  'pt_PT',
  'en_US',
  'en_GB',
  'en',
  'es',
  'es_ES',
  'es_MX',
  'fr',
  'fr_FR',
  'de',
  'it',
  'nl',
  'pl',
  'ru',
  'tr',
  'lt',
];

export function TemplateManager() {
  const supabase = createClient();
  const { user, loading: authLoading } = useAuth();
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  // Template id being edited; null means the dialog creates a new one.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [form, setForm] = useState<TemplateFormData>(emptyForm);
  const [submittingIds, setSubmittingIds] = useState<Record<string, boolean>>({});
  // Set when Meta refuses a submission because the template name is
  // still being deleted (transient) or locked for 30 days (the deleted
  // template had been approved). Drives the retry-or-rename dialog.
  const [nameConflict, setNameConflict] = useState<{
    templateId: string;
    templateName: string;
    suggestedName: string;
  } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [templateToDelete, setTemplateToDelete] = useState<MessageTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }
    fetchTemplates(user.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user?.id]);

  async function fetchTemplates(userId: string) {
    try {
      setLoading(true);

      const { data, error } = await supabase
        .from('message_templates')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setTemplates(data || []);
    } catch (err) {
      console.error('Failed to fetch templates:', err);
      toast.error(t('settings.templates.errorLoad'));
    } finally {
      setLoading(false);
    }
  }

  function openCreateDialog() {
    setEditingId(null);
    setForm(emptyForm);
    setDialogOpen(true);
  }

  function openEditDialog(template: MessageTemplate) {
    setEditingId(template.id);
    setForm({
      name: template.name,
      category: template.category,
      language: template.language || DEFAULT_TEMPLATE_LANGUAGE,
      body_text: template.body_text,
      header_type: template.header_type || '',
      footer_text: template.footer_text || '',
    });
    setDialogOpen(true);
  }

  async function handleSave() {
    if (!form.name.trim()) {
      toast.error(t('settings.templates.errorNameRequired'));
      return;
    }
    if (!form.body_text.trim()) {
      toast.error(t('settings.templates.errorBodyRequired'));
      return;
    }
    // Meta rejects bodies that open or close with a variable — catch
    // it here instead of burning a submission round-trip.
    if (hasVariableAtBounds(form.body_text)) {
      toast.error(t('settings.templates.errorVariableBounds'));
      return;
    }

    try {
      setSaving(true);
      if (!user) {
        toast.error(t('settings.templates.errorAuth'));
        return;
      }

      if (editingId) {
        const original = templates.find((tpl) => tpl.id === editingId);
        const newName = form.name.trim();

        // Name changes must go through the rename endpoint so the new
        // name cascades into automation steps atomically (migration
        // 024). A plain UPDATE here would orphan those references.
        if (original && newName !== original.name) {
          const res = await fetch('/api/whatsapp/templates/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ template_id: editingId, new_name: newName }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data?.error || t('settings.templates.errorRename'));
          }
        }

        // Edited content invalidates whatever verdict Meta gave the
        // old content — back to Draft, ready to resubmit.
        const { error } = await supabase
          .from('message_templates')
          .update({
            category: form.category,
            language: form.language.trim() || DEFAULT_TEMPLATE_LANGUAGE,
            body_text: form.body_text.trim(),
            body_example: buildBodyExample(form.body_text.trim()),
            header_type: form.header_type || null,
            footer_text: form.footer_text.trim() || null,
            status: 'Draft' as const,
            rejection_reason: null,
          })
          .eq('id', editingId);

        if (error) throw error;
        toast.success(t('settings.templates.successUpdate'));
      } else {
        const payload = {
          user_id: user.id,
          name: form.name.trim(),
          category: form.category,
          language: form.language.trim() || DEFAULT_TEMPLATE_LANGUAGE,
          body_text: form.body_text.trim(),
          body_example: buildBodyExample(form.body_text.trim()),
          header_type: form.header_type || null,
          footer_text: form.footer_text.trim() || null,
          status: 'Draft' as const,
        };

        const { error } = await supabase
          .from('message_templates')
          .insert(payload);

        if (error) throw error;
        toast.success(t('settings.templates.successCreate'));
      }

      setDialogOpen(false);
      setEditingId(null);
      setForm(emptyForm);
      if (user) await fetchTemplates(user.id);
    } catch (err) {
      console.error('Save error:', err);
      toast.error(
        err instanceof Error && editingId
          ? err.message
          : t(editingId ? 'settings.templates.errorUpdate' : 'settings.templates.errorCreate'),
      );
    } finally {
      setSaving(false);
    }
  }

  /**
   * Pull approved templates from Meta and upsert them into the local
   * catalog. After this runs, every local row is guaranteed to match
   * something Meta will actually accept on send — stops users getting
   * stuck on error #132001 "Template name does not exist".
   */
  async function handleSyncFromMeta() {
    if (!user) return;
    setSyncing(true);
    try {
      const res = await fetch('/api/whatsapp/templates/sync', {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Sync failed (HTTP ${res.status})`);
      }
      toast.success(
        t('settings.templates.successSyncDetails')
          .replace('{total}', String(data.total))
          .replace('{plural}', data.total === 1 ? '' : 's')
          .replace('{inserted}', String(data.inserted))
          .replace('{updated}', String(data.updated))
      );
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        // Surface per-template failures so users don't trust a green
        // toast that hides silent drift.
        const preview = data.errors.slice(0, 3).map(
          (e: { name: string; language: string; message: string }) =>
            `${e.name} (${e.language})`,
        );
        const suffix =
          data.errors.length > 3 ? `, +${data.errors.length - 3} more` : '';
        toast.error(`${t('settings.templates.errorSyncFailed')}: ${preview.join(', ')}${suffix}`);
      }
      if (data.truncated) {
        toast.warning(t('settings.templates.warningSyncPagination'));
      }
      await fetchTemplates(user.id);
    } catch (err) {
      console.error('Template sync error:', err);
      toast.error(
        err instanceof Error ? err.message : t('settings.templates.errorSync'),
      );
    } finally {
      setSyncing(false);
    }
  }

  async function handleSubmitToMeta(id: string) {
    setSubmittingIds((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await fetch('/api/whatsapp/templates/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: id }),
      });
      const data = await res.json();
      if (res.status === 409 && data?.reason === 'name_conflict') {
        const tpl = templates.find((candidate) => candidate.id === id);
        setNameConflict({
          templateId: id,
          templateName: tpl?.name ?? '',
          suggestedName: data.suggested_name,
        });
        return;
      }
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to submit template');
      }
      toast.success(t('settings.templates.successSubmit'));
      if (user) await fetchTemplates(user.id);
    } catch (err) {
      console.error('Submit error:', err);
      toast.error(err instanceof Error ? err.message : t('settings.templates.errorSubmit'));
    } finally {
      setSubmittingIds((prev) => ({ ...prev, [id]: false }));
    }
  }

  function handleConflictRetry() {
    if (!nameConflict) return;
    const id = nameConflict.templateId;
    setNameConflict(null);
    void handleSubmitToMeta(id);
  }

  /**
   * Rename the conflicting template to the suggested `_vN` name (the
   * server cascades the rename into every automation step that uses
   * it) and immediately resubmit under the new name. If Meta still
   * refuses, the conflict dialog reopens with the next suffix.
   */
  async function handleConflictRename() {
    if (!nameConflict) return;
    const { templateId, suggestedName } = nameConflict;
    setRenaming(true);
    try {
      const res = await fetch('/api/whatsapp/templates/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: templateId, new_name: suggestedName }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || t('settings.templates.errorRename'));
      }
      toast.success(
        t('settings.templates.successRename')
          .replace('{name}', data.new_name ?? suggestedName)
          .replace('{count}', String(data.automations_updated ?? 0)),
      );
      setNameConflict(null);
      if (user) await fetchTemplates(user.id);
      await handleSubmitToMeta(templateId);
    } catch (err) {
      console.error('Rename error:', err);
      toast.error(err instanceof Error ? err.message : t('settings.templates.errorRename'));
    } finally {
      setRenaming(false);
    }
  }

  async function handleDelete(id: string) {
    setDeleting(true);
    try {
      const { error } = await supabase
        .from('message_templates')
        .delete()
        .eq('id', id);

      if (error) throw error;
      toast.success(t('settings.templates.successDelete'));
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      setTemplateToDelete(null);
    } catch (err) {
      console.error('Delete error:', err);
      toast.error(t('settings.templates.errorDelete'));
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return <PanelLoading />;
  }

  return (
    <div className="space-y-4 mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-white">{t('settings.templates.titleLabel')}</h2>
          <p className="text-sm text-slate-400">
            {t('settings.templates.subtitleLabel')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={handleSyncFromMeta}
            disabled={syncing}
            className="border-slate-700 bg-transparent text-slate-300 hover:bg-slate-800"
            title={t('settings.templates.syncTitle')}
          >
            <RefreshCw
              className={`size-4 ${syncing ? 'animate-spin' : ''}`}
            />
            {syncing ? t('settings.templates.syncingLabel') : t('settings.templates.syncButton')}
          </Button>
          <Button
            onClick={openCreateDialog}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            <Plus className="size-4" />
            {t('settings.templates.newTemplateButton')}
          </Button>
        </div>
      </div>

      {templates.length === 0 ? (
        <Card className="bg-slate-900 border-slate-700 ring-0 ring-transparent">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-slate-400 text-sm">{t('settings.templates.emptyTitle')}</p>
            <p className="text-slate-500 text-xs mt-1">{t('settings.templates.emptyDesc')}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {templates.map((template) => (
            <Card key={template.id} className="bg-slate-900 border-slate-700 ring-0 ring-transparent">
              <CardContent className="flex items-start justify-between pt-4">
                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-medium text-white">{template.name}</h3>
                    <Badge
                      className={`text-xs border ${categoryColors[template.category] || ''}`}
                    >
                      {t(`settings.templates.categories.${template.category}`)}
                    </Badge>
                    <Badge
                      className={`text-xs border ${statusColors[template.status || 'Draft'] || ''}`}
                    >
                      {template.status ? (
                        (template.status.toLowerCase() === 'approved' || template.status.toLowerCase() === 'pending' || template.status.toLowerCase() === 'rejected')
                          ? t(`settings.templates.${template.status.toLowerCase() as 'approved' | 'pending' | 'rejected'}`)
                          : t('settings.templates.draft')
                      ) : t('settings.templates.draft')}
                    </Badge>
                    {template.language && (
                      <span className="text-xs text-slate-500 uppercase">{template.language}</span>
                    )}
                  </div>
                  <p className="text-sm text-slate-400 line-clamp-2">{template.body_text}</p>
                  {template.footer_text && (
                    <p className="text-xs text-slate-500 italic">{template.footer_text}</p>
                  )}
                  {template.status === 'Rejected' && template.rejection_reason && (
                    <p className="text-xs text-red-400">
                      {t('settings.templates.rejectionReasonLabel')}: {template.rejection_reason}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0 ml-2">
                  {/* Draft and Rejected are the only pre-submission
                      states: both editable and both submittable (the
                      submit endpoint accepts either). */}
                  {(template.status === 'Draft' || template.status === 'Rejected' || !template.status) && (
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => openEditDialog(template)}
                      aria-label={t('settings.templates.editButton')}
                      title={t('settings.templates.editButton')}
                      className="text-slate-400 hover:text-white hover:bg-slate-800"
                    >
                      <Pencil className="size-4" />
                    </Button>
                  )}
                  {(template.status === 'Draft' || template.status === 'Rejected' || !template.status) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleSubmitToMeta(template.id)}
                      disabled={submittingIds[template.id]}
                      className="border-slate-700 bg-transparent text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      {submittingIds[template.id] ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Send className="size-3.5 mr-1" />
                      )}
                      {submittingIds[template.id]
                        ? t('settings.templates.submitting')
                        : t('settings.templates.submitToMeta')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setTemplateToDelete(template)}
                    aria-label={t('settings.templates.deleteButton')}
                    title={t('settings.templates.deleteButton')}
                    className="text-slate-400 hover:text-red-400 hover:bg-red-950/30"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Create / Edit Template Dialog */}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingId(null);
        }}
      >
        <DialogContent className="bg-slate-900 border-slate-700 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-white">
              {t(editingId ? 'settings.templates.dialogTitleEdit' : 'settings.templates.dialogTitle')}
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              {t(editingId ? 'settings.templates.dialogDescEdit' : 'settings.templates.dialogDesc')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label className="text-slate-300">{t('settings.templates.nameLabel')}</Label>
              <Input
                placeholder={t('settings.templates.namePlaceholder')}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label className="text-slate-300">{t('settings.templates.categoryLabel')}</Label>
                <Select
                  value={form.category}
                  onValueChange={(val) =>
                    setForm({ ...form, category: val as MessageTemplate['category'] })
                  }
                >
                  <SelectTrigger className="w-full bg-slate-800 border-slate-700 text-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-slate-800 border-slate-700">
                    {CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat} className="text-white focus:bg-slate-700 focus:text-white">
                        {t(`settings.templates.categories.${cat}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label className="text-slate-300">{t('settings.templates.languageLabel')}</Label>
                <Input
                  list="template-language-codes"
                  placeholder="pt_BR"
                  value={form.language}
                  onChange={(e) => setForm({ ...form, language: e.target.value })}
                  className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500"
                />
                <datalist id="template-language-codes">
                  {COMMON_LANGUAGE_CODES.map((code) => (
                    <option key={code} value={code} />
                  ))}
                </datalist>
                <p className="text-xs text-slate-400">
                  {t('settings.templates.languageHelp')}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-slate-300">{t('settings.templates.headerTypeLabel')}</Label>
              <Select
                value={form.header_type}
                // 'none' is a sentinel SelectItem — store '' so the save
                // path maps it to NULL (the DB CHECK only allows real types).
                onValueChange={(val) => setForm({ ...form, header_type: !val || val === 'none' ? '' : val })}
              >
                <SelectTrigger className="w-full bg-slate-800 border-slate-700 text-white">
                  <SelectValue placeholder={t('settings.templates.headerTypeNone')} />
                </SelectTrigger>
                <SelectContent className="bg-slate-800 border-slate-700">
                  <SelectItem value="none" className="text-white focus:bg-slate-700 focus:text-white">
                    {t('settings.templates.headerTypeNone')}
                  </SelectItem>
                  {HEADER_TYPES.map((type) => (
                    <SelectItem key={type} value={type} className="text-white focus:bg-slate-700 focus:text-white">
                      {t(`settings.templates.headerTypes.${type}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label className="text-slate-300">{t('settings.templates.bodyTextLabel')}</Label>
              <Textarea
                placeholder={t('settings.templates.bodyTextPlaceholder')}
                value={form.body_text}
                onChange={(e) => setForm({ ...form, body_text: e.target.value })}
                rows={4}
                className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 resize-none"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-slate-300">{t('settings.templates.footerTextLabel')}</Label>
              <Input
                placeholder={t('settings.templates.footerTextPlaceholder')}
                value={form.footer_text}
                onChange={(e) => setForm({ ...form, footer_text: e.target.value })}
                className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500"
              />
            </div>
          </div>

          <DialogFooter className="bg-slate-900 border-slate-700">
            <Button
              variant="outline"
              onClick={() => setDialogOpen(false)}
              className="border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              {t('settings.templates.cancelButton')}
            </Button>
            <Button
              onClick={handleSave}
              disabled={saving}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {saving ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t(editingId ? 'settings.templates.updating' : 'settings.templates.creating')}
                </>
              ) : (
                t(editingId ? 'settings.templates.updateButton' : 'settings.templates.createButton')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Name-conflict dialog: Meta refused the submission because a
          same-name template is still being deleted (resolves in ~1 min)
          or the name is locked for 30 days (it was approved before
          deletion). The app can't tell the cases apart from the error
          payload, so the operator picks: wait-and-retry, or rename to
          the next free _vN suffix and resubmit. */}
      <Dialog
        open={nameConflict !== null}
        onOpenChange={(open) => {
          if (!open) setNameConflict(null);
        }}
      >
        <DialogContent className="bg-slate-900 border-slate-700 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-white">
              {t('settings.templates.conflictTitle')}
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              {t('settings.templates.conflictDesc').replace(
                '{name}',
                nameConflict?.templateName ?? '',
              )}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-slate-400">
            {t('settings.templates.conflictHint')}
          </p>
          <DialogFooter className="bg-slate-900 border-slate-700">
            <Button
              variant="outline"
              onClick={handleConflictRetry}
              disabled={renaming}
              className="border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              {t('settings.templates.conflictRetry')}
            </Button>
            <Button
              onClick={handleConflictRename}
              disabled={renaming}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {renaming ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('settings.templates.renaming')}
                </>
              ) : (
                t('settings.templates.conflictRename').replace(
                  '{name}',
                  nameConflict?.suggestedName ?? '',
                )
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={templateToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setTemplateToDelete(null);
        }}
        title={t('settings.templates.deleteConfirmTitle')}
        description={t('settings.templates.deleteConfirmDesc').replace(
          '{name}',
          templateToDelete?.name ?? '',
        )}
        confirmLabel={t('settings.templates.deleteButton')}
        onConfirm={() => {
          if (templateToDelete) void handleDelete(templateToDelete.id);
        }}
        busy={deleting}
      />
    </div>
  );
}
