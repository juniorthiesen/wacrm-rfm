'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ArrowLeft, Send, Loader2, Users, Save } from 'lucide-react';
import { useTranslation } from '@/hooks/use-translation';
import { formatNumber } from '@/lib/format';
import {
  ESTIMATED_COST_PER_MESSAGE_BRL,
  estimateBroadcastCostBRL,
  formatBRL,
} from '@/lib/broadcasts/derived-status';

const COST_PER_MESSAGE_KEY = 'wacrm:broadcast-cost-per-message-brl';

interface AudienceConfig {
  type: string | null;
  tagIds?: string[];
  customField?: {
    fieldId: string;
    operator: 'is' | 'is_not' | 'contains';
    value: string;
  };
  csvContacts?: { phone: string; name?: string }[];
  excludeTagIds?: string[];
}

interface Step4Props {
  name: string;
  onNameChange: (name: string) => void;
  template: MessageTemplate;
  audience: AudienceConfig;
  onSend: () => void;
  onSaveDraft?: () => void;
  onBack: () => void;
  isProcessing: boolean;
  progress: number;
}

export function Step4ScheduleSend({
  name,
  onNameChange,
  template,
  audience,
  onSend,
  onSaveDraft,
  onBack,
  isProcessing,
  progress,
}: Step4Props) {
  const { t } = useTranslation();
  const [showConfirm, setShowConfirm] = useState(false);
  const [estimatedReach, setEstimatedReach] = useState<number>(0);
  const [loadingReach, setLoadingReach] = useState(true);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  // Editable estimate (F24): starts from the documented illustrative
  // constant, operator overwrites with their real Meta billing value.
  const [costPerMessage, setCostPerMessage] = useState<number>(
    ESTIMATED_COST_PER_MESSAGE_BRL,
  );
  const [costInput, setCostInput] = useState<string>(
    String(ESTIMATED_COST_PER_MESSAGE_BRL).replace('.', ','),
  );

  useEffect(() => {
    try {
      const saved = Number(
        window.localStorage.getItem(COST_PER_MESSAGE_KEY),
      );
      if (Number.isFinite(saved) && saved > 0) {
        setCostPerMessage(saved);
        setCostInput(String(saved).replace('.', ','));
      }
    } catch {
      // keep the documented default estimate
    }
  }, []);

  function updateCostPerMessage(value: string) {
    setCostInput(value);
    const parsed = Number(value.replace(',', '.'));
    const next = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    setCostPerMessage(next);
    try {
      window.localStorage.setItem(COST_PER_MESSAGE_KEY, String(next));
    } catch {
      // ignore
    }
  }

  const estimatedCost = estimateBroadcastCostBRL(
    estimatedReach,
    costPerMessage,
  );

  useEffect(() => {
    async function calculateReach() {
      setLoadingReach(true);
      try {
        const supabase = createClient();

        let baseIds: Set<string> | null = null;

        if (audience.type === 'all') {
          // Full-table count below, adjusted by excludes.
        } else if (audience.type === 'tags' && audience.tagIds?.length) {
          const { data } = await supabase
            .from('contact_tags')
            .select('contact_id')
            .in('tag_id', audience.tagIds);
          baseIds = new Set((data ?? []).map((r) => r.contact_id));
        } else if (
          audience.type === 'custom_field' &&
          audience.customField?.fieldId &&
          audience.customField.value
        ) {
          const { fieldId, operator, value } = audience.customField;
          let q = supabase
            .from('contact_custom_values')
            .select('contact_id')
            .eq('custom_field_id', fieldId);
          if (operator === 'is') q = q.eq('value', value);
          else if (operator === 'is_not') q = q.neq('value', value);
          else q = q.ilike('value', `%${value}%`);
          const { data } = await q;
          baseIds = new Set((data ?? []).map((r) => r.contact_id));
        } else if (audience.type === 'csv' && audience.csvContacts) {
          setEstimatedReach(audience.csvContacts.length);
          return;
        } else {
          setEstimatedReach(0);
          return;
        }

        let excludeSet: Set<string> | null = null;
        if (audience.excludeTagIds?.length) {
          const { data: excludeRows } = await supabase
            .from('contact_tags')
            .select('contact_id')
            .in('tag_id', audience.excludeTagIds);
          excludeSet = new Set((excludeRows ?? []).map((r) => r.contact_id));
        }

        if (baseIds) {
          setEstimatedReach(
            [...baseIds].filter((id) => !excludeSet?.has(id)).length,
          );
        } else {
          const { count } = await supabase
            .from('contacts')
            .select('*', { count: 'exact', head: true });
          const total = count ?? 0;
          setEstimatedReach(
            excludeSet ? Math.max(0, total - excludeSet.size) : total,
          );
        }
      } catch {
        // Reach stays at the last known value; send stays blocked at 0.
      } finally {
        setLoadingReach(false);
      }
    }

    calculateReach();
  }, [audience]);

  const audienceLabel =
    audience.type === 'all'
      ? t('broadcasts.audienceLabels.all')
      : audience.type === 'tags'
        ? t('broadcasts.audienceLabels.tags').replace('{count}', String(audience.tagIds?.length ?? 0))
        : audience.type === 'csv'
          ? t('broadcasts.audienceLabels.csv')
          : t('broadcasts.audienceLabels.custom');

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">{t('broadcasts.reviewSendTitle')}</h2>
        <p className="mt-1 text-sm text-slate-400">
          {t('broadcasts.reviewSendDesc')}
        </p>
      </div>

      {/* Broadcast Name */}
      <div>
        <label className="mb-1.5 block text-sm font-medium text-white">{t('broadcasts.broadcastNameLabel')}</label>
        <Input
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={t('broadcasts.broadcastNamePlaceholder')}
          className="border-slate-700 bg-slate-800 text-white placeholder:text-slate-500"
        />
      </div>

      {/* Summary Card */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
        <p className="text-sm font-medium text-white">{t('broadcasts.summaryLabel')}</p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-xs text-slate-400">{t('nav.templateCol') || t('settings.tabs.templates')}</p>
            <p className="text-white">{template.name}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">{t('broadcasts.audienceLabel')}</p>
            <p className="text-white">{audienceLabel}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">{t('broadcasts.estimatedReachLabel')}</p>
            <div className="flex items-center gap-1.5">
              {loadingReach ? (
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
              ) : (
                <>
                  <Users className="h-3.5 w-3.5 text-primary" />
                  <p className="font-medium text-white">{formatNumber(estimatedReach)}</p>
                </>
              )}
            </div>
          </div>
          <div>
            <p className="text-xs text-slate-400">{t('broadcasts.languageLabel')}</p>
            <p className="text-white">{template.language ?? 'pt_BR'}</p>
          </div>
        </div>
      </div>

      {/* Cost estimate + consent (F24) */}
      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label
              htmlFor="broadcast-cost-per-message"
              className="mb-1.5 block text-sm font-medium text-white"
            >
              Custo estimado por mensagem (R$)
            </label>
            <Input
              id="broadcast-cost-per-message"
              inputMode="decimal"
              value={costInput}
              onChange={(e) => updateCostPerMessage(e.target.value)}
              className="w-36 border-slate-700 bg-slate-800 text-white"
            />
          </div>
          <p className="pb-2 text-sm text-slate-300" aria-live="polite">
            Estimativa para {formatNumber(estimatedReach)}{' '}
            destinatários:{' '}
            <strong className="text-white">{formatBRL(estimatedCost)}</strong>
          </p>
        </div>
        <p className="text-xs text-slate-500">
          Valor apenas estimado, para planejamento — não é preço oficial da
          Meta. O custo real depende da categoria do modelo e da tabela
          vigente na sua conta; ajuste o valor acima com o da sua fatura.
        </p>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2.5 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={consentConfirmed}
            onChange={(e) => setConsentConfirmed(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-500"
          />
          <span>
            Confirmo que os destinatários consentiram em receber mensagens e
            que quem pediu para sair (opt-out) foi excluído deste público.
          </span>
        </label>
      </div>

      {/* Processing overlay */}
      {isProcessing && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <p className="text-sm font-medium text-white">{t('broadcasts.sendingBroadcast')}</p>
            </div>
            <span className="text-xs font-medium text-primary">{progress}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-800">
            <div
              className="h-1.5 rounded-full bg-primary transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4">
        <Button
          variant="outline"
          onClick={onBack}
          disabled={isProcessing}
          className="border-slate-700 text-slate-300"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('common.back')}
        </Button>

        <div className="flex items-center gap-2">
          {onSaveDraft && (
            <Button
              variant="outline"
              onClick={onSaveDraft}
              disabled={!name.trim() || isProcessing}
              className="border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {t('broadcasts.saveAsDraft')}
            </Button>
          )}

          <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
          <DialogTrigger
            render={
              <Button
                disabled={
                  !name.trim() ||
                  isProcessing ||
                  !consentConfirmed ||
                  loadingReach ||
                  estimatedReach === 0
                }
                title={
                  !consentConfirmed
                    ? 'Confirme o consentimento dos destinatários para enviar'
                    : estimatedReach === 0
                      ? 'Nenhum destinatário neste público'
                      : undefined
                }
                className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              />
            }
          >
            <Send className="h-4 w-4" />
            {t('broadcasts.sendBroadcast')}
          </DialogTrigger>
          <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-white">{t('broadcasts.confirmBroadcastTitle')}</DialogTitle>
              <DialogDescription className="text-slate-400">
                {t('broadcasts.confirmBroadcastDesc')
                  .replace('{reach}', formatNumber(estimatedReach))
                  .replace('{template}', template.name)}
              </DialogDescription>
              <div className="space-y-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2.5 text-sm text-slate-200">
                <p>
                  Público: {audienceLabel} ·{' '}
                  {formatNumber(estimatedReach)} destinatários
                </p>
                <p>
                  Custo estimado: {formatBRL(estimatedCost)} (
                  {formatBRL(costPerMessage)} por mensagem — estimativa, não
                  é preço oficial da Meta)
                </p>
                <p className="text-xs text-slate-400">
                  Consentimento confirmado e opt-outs excluídos por você.
                  Depois de enviar não dá para desfazer.
                </p>
              </div>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowConfirm(false)}
                className="border-slate-700 text-slate-300"
              >
                {t('common.cancel')}
              </Button>
              <Button
                disabled={!consentConfirmed || estimatedReach === 0}
                onClick={() => {
                  setShowConfirm(false);
                  onSend();
                }}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Send className="h-4 w-4" />
                {t('broadcasts.confirmSendButton')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </div>
      </div>
    </div>
  );
}
