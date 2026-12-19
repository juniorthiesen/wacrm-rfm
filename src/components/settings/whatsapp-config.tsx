'use client';

import { useEffect, useState, useCallback } from 'react';
import { toast } from 'sonner';
import {
  Eye,
  EyeOff,
  Copy,
  CheckCircle2,
  XCircle,
  Loader2,
  ExternalLink,
  Zap,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useTranslation } from '@/hooks/use-translation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion';
import type { WhatsAppConfig as WhatsAppConfigType } from '@/types';
import { ConfirmDialog } from '@/components/settings/confirm-dialog';
import { PanelLoading } from '@/components/settings/panel-loading';
import { openHelp } from '@/components/layout/help-dialog';

const MASKED_TOKEN = '••••••••••••••••';

type ConnectionStatus = 'connected' | 'disconnected' | 'unknown';
type ResetReason = 'token_corrupted' | 'meta_api_error' | null;

export function WhatsAppConfig() {
  const supabase = createClient();
  const { user, loading: authLoading } = useAuth();
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [config, setConfig] = useState<WhatsAppConfigType | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('unknown');
  const [resetReason, setResetReason] = useState<ResetReason>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');

  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [tokenEdited, setTokenEdited] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/whatsapp/webhook`
      : '';

  const fetchConfig = useCallback(async (userId: string) => {
    setLoading(true);
    try {
      // Load form values from Supabase (shows what's in DB)
      const { data, error } = await supabase
        .from('whatsapp_config')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        console.error('Failed to load config row:', error);
      }

      if (data) {
        setConfig(data);
        setPhoneNumberId(data.phone_number_id || '');
        setWabaId(data.waba_id || '');
        setAccessToken(MASKED_TOKEN);
        setVerifyToken('');
        setTokenEdited(false);
      } else {
        setConfig(null);
        setPhoneNumberId('');
        setWabaId('');
        setAccessToken('');
        setVerifyToken('');
        setTokenEdited(false);
      }

      // Then verify health via the API (decrypts token + pings Meta)
      if (data) {
        try {
          const res = await fetch('/api/whatsapp/config', { method: 'GET' });
          const payload = await res.json();

          if (payload.connected) {
            setConnectionStatus('connected');
            setResetReason(null);
            setStatusMessage('');
          } else {
            setConnectionStatus('disconnected');
            setResetReason(payload.needs_reset ? 'token_corrupted' : payload.reason === 'meta_api_error' ? 'meta_api_error' : null);
            setStatusMessage(payload.message || '');
          }
        } catch (err) {
          console.error('Health check failed:', err);
          setConnectionStatus('disconnected');
        }
      } else {
        setConnectionStatus('disconnected');
        setResetReason(null);
        setStatusMessage('');
      }
    } catch (err) {
      console.error('fetchConfig error:', err);
      toast.error(t('settings.whatsapp.errorLoadConfig'));
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }
    fetchConfig(user.id);
  }, [authLoading, user, fetchConfig]);

  async function handleSave() {
    if (!phoneNumberId.trim()) {
      toast.error(t('settings.whatsapp.errorPhoneRequired'));
      return;
    }
    if (!config && (!accessToken.trim() || !tokenEdited)) {
      toast.error(t('settings.whatsapp.errorTokenRequired'));
      return;
    }

    try {
      setSaving(true);

      // Always POST through the API — it verifies with Meta and encrypts
      // the access_token server-side with ENCRYPTION_KEY. Skipping this
      // and writing direct to Supabase stores the token in plaintext,
      // which then fails decryption on every subsequent health check.
      const payload: Record<string, unknown> = {
        phone_number_id: phoneNumberId.trim(),
        waba_id: wabaId.trim() || null,
        verify_token: verifyToken.trim() || null,
      };

      if (tokenEdited && accessToken !== MASKED_TOKEN && accessToken.trim()) {
        payload.access_token = accessToken.trim();
      } else if (config) {
        // Existing config — reuse stored encrypted token by decrypting on the
        // server. But our POST handler requires an access_token to verify
        // with Meta. If the user didn't change the token, we need to signal
        // that. Simplest: require token re-entry if they're updating.
        toast.error(t('settings.whatsapp.errorReenterToken'));
        setSaving(false);
        return;
      }

      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error || t('settings.whatsapp.errorLoadConfig'));
        setSaving(false);
        return;
      }

      toast.success(
        data.phone_info?.verified_name
          ? t('settings.whatsapp.successConnectedTo').replace('{name}', data.phone_info.verified_name)
          : t('settings.whatsapp.successSaved')
      );

      if (user) await fetchConfig(user.id);
    } catch (err) {
      console.error('Save error:', err);
      toast.error(t('settings.whatsapp.errorLoadConfig'));
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    try {
      setTesting(true);
      const res = await fetch('/api/whatsapp/config', { method: 'GET' });
      const payload = await res.json();

      if (payload.connected) {
        setConnectionStatus('connected');
        setResetReason(null);
        setStatusMessage('');
        toast.success(
          payload.phone_info?.verified_name
            ? t('settings.whatsapp.successConnectedTo').replace('{name}', payload.phone_info.verified_name)
            : t('settings.whatsapp.successTest')
        );
      } else {
        setConnectionStatus('disconnected');
        setResetReason(payload.needs_reset ? 'token_corrupted' : payload.reason === 'meta_api_error' ? 'meta_api_error' : null);
        setStatusMessage(payload.message || '');
        toast.error(payload.message || t('settings.whatsapp.errorTest'));
      }
    } catch (err) {
      console.error('Test connection error:', err);
      setConnectionStatus('disconnected');
      toast.error(t('settings.whatsapp.errorTestNetwork'));
    } finally {
      setTesting(false);
    }
  }

  async function handleReset() {

    try {
      setResetting(true);
      const res = await fetch('/api/whatsapp/config', { method: 'DELETE' });
      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error || t('settings.whatsapp.errorLoadConfig'));
        return;
      }

      toast.success(t('settings.whatsapp.successReset'));
      setConfig(null);
      setPhoneNumberId('');
      setWabaId('');
      setAccessToken('');
      setVerifyToken('');
      setTokenEdited(false);
      setConnectionStatus('disconnected');
      setResetReason(null);
      setStatusMessage('');
    } catch (err) {
      console.error('Reset error:', err);
      toast.error(t('settings.whatsapp.errorLoadConfig'));
    } finally {
      setResetting(false);
      setResetDialogOpen(false);
    }
  }

  function handleCopyWebhookUrl() {
    navigator.clipboard.writeText(webhookUrl);
    toast.success(t('settings.whatsapp.successCopy'));
  }

  if (loading) {
    return <PanelLoading />;
  }

  const showResetBanner = resetReason === 'token_corrupted';

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px] mt-4">
      {/* Main config form */}
      <div className="space-y-6">
        {/* Corrupted-token reset banner */}
        {showResetBanner && (
          <Alert className="bg-amber-950/40 border-amber-600/40">
            <div className="flex items-start gap-3">
              <AlertTriangle className="size-5 text-amber-400 mt-0.5 shrink-0" />
              <div className="flex-1">
                <AlertTitle className="text-amber-200 mb-1">
                  {t('settings.whatsapp.errorDecryption')}
                </AlertTitle>
                <AlertDescription className="text-amber-100/80 text-sm">
                  {statusMessage}
                </AlertDescription>
                <Button
                  onClick={() => setResetDialogOpen(true)}
                  disabled={resetting}
                  size="sm"
                  className="mt-3 bg-amber-600 hover:bg-amber-700 text-white"
                >
                  {resetting ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      {t('settings.whatsapp.resetting')}
                    </>
                  ) : (
                    <>
                      <RotateCcw className="size-4" />
                      {t('settings.whatsapp.resetButton')}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </Alert>
        )}

        {/* Connection Status */}
        <Alert className="bg-slate-900 border-slate-700">
          <div className="flex items-center gap-2">
            {connectionStatus === 'connected' ? (
              <CheckCircle2 className="size-4 text-primary" />
            ) : (
              <XCircle className="size-4 text-red-500" />
            )}
            <AlertTitle className="text-white mb-0">
              {connectionStatus === 'connected' ? t('settings.whatsapp.connectedLabel') : t('settings.whatsapp.disconnectedLabel')}
            </AlertTitle>
          </div>
          <AlertDescription className="text-slate-400">
            {connectionStatus === 'connected'
              ? t('settings.whatsapp.connectedDesc')
              : statusMessage ||
                t('settings.whatsapp.disconnectedDesc')}
          </AlertDescription>
        </Alert>

        {/* API Credentials */}
        <Card className="bg-slate-900 border-slate-700 ring-0 ring-transparent">
          <CardHeader>
            <CardTitle className="text-white">{t('settings.whatsapp.credentialsCardTitle')}</CardTitle>
            <CardDescription className="text-slate-400">
              {t('settings.whatsapp.plainIntro')}{' '}
              <button
                type="button"
                onClick={openHelp}
                className="font-medium text-primary hover:text-primary/80"
              >
                {t('settings.whatsapp.helpLink')}
              </button>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <h3 className="text-sm font-semibold text-white">{t('settings.whatsapp.stepIds')}</h3>
            <div className="space-y-2">
              <Label htmlFor="wa-phone-id" className="text-slate-300">{t('settings.whatsapp.phoneIdLabel')}</Label>
              <p className="text-xs leading-relaxed text-slate-400">{t('settings.whatsapp.phoneIdHelp')}</p>
              <Input
                id="wa-phone-id"
                inputMode="numeric"
                autoComplete="off"
                placeholder={t('settings.whatsapp.phonePlaceholder')}
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
                className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="wa-waba-id" className="text-slate-300">{t('settings.whatsapp.wabaIdLabel')}</Label>
              <p className="text-xs leading-relaxed text-slate-400">{t('settings.whatsapp.wabaIdHelp')}</p>
              <Input
                id="wa-waba-id"
                inputMode="numeric"
                autoComplete="off"
                placeholder={t('settings.whatsapp.wabaPlaceholder')}
                value={wabaId}
                onChange={(e) => setWabaId(e.target.value)}
                className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500"
              />
            </div>

            <h3 className="pt-2 text-sm font-semibold text-white">{t('settings.whatsapp.stepToken')}</h3>
            <div className="space-y-2">
              <Label htmlFor="wa-token" className="text-slate-300">{t('settings.whatsapp.tokenLabel')}</Label>
              <p className="text-xs leading-relaxed text-slate-400">{t('settings.whatsapp.tokenPlainHelp')}</p>
              <div className="relative">
                <Input
                  id="wa-token"
                  autoComplete="off"
                  type={showToken ? 'text' : 'password'}
                  placeholder={t('settings.whatsapp.tokenPlaceholder')}
                  value={accessToken}
                  onChange={(e) => {
                    setAccessToken(e.target.value);
                    setTokenEdited(true);
                  }}
                  onFocus={() => {
                    if (accessToken === MASKED_TOKEN) {
                      setAccessToken('');
                      setTokenEdited(true);
                    }
                  }}
                  className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  aria-label={t(showToken ? 'settings.whatsapp.hideToken' : 'settings.whatsapp.showToken')}
                  aria-pressed={showToken}
                  className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:text-white"
                >
                  {showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              {config && !tokenEdited && (
                <p className="text-xs text-slate-400">
                  {t('settings.whatsapp.tokenHelp')}
                </p>
              )}
            </div>

            <h3 className="pt-2 text-sm font-semibold text-white">{t('settings.whatsapp.stepVerify')}</h3>
            <div className="space-y-2">
              <Label htmlFor="wa-verify-token" className="text-slate-300">{t('settings.whatsapp.verifyTokenLabel')}</Label>
              <p className="text-xs leading-relaxed text-slate-400">{t('settings.whatsapp.verifyPlainHelp')}</p>
              <Input
                id="wa-verify-token"
                autoComplete="off"
                placeholder={t('settings.whatsapp.verifyPlaceholder')}
                value={verifyToken}
                onChange={(e) => setVerifyToken(e.target.value)}
                className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500"
              />
              <p className="text-xs text-slate-400">
                {t('settings.whatsapp.verifyTokenHelp')}
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Webhook URL */}
        <Card className="bg-slate-900 border-slate-700 ring-0 ring-transparent">
          <CardHeader>
            <CardTitle className="text-white">{t('settings.whatsapp.webhookCardTitle')}</CardTitle>
            <CardDescription className="text-slate-400">
              {t('settings.whatsapp.stepWebhook')} — {t('settings.whatsapp.webhookPlainHelp')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label htmlFor="wa-webhook-url" className="text-slate-300">{t('settings.whatsapp.webhookUrlLabel')}</Label>
              <div className="flex gap-2">
                <Input
                  id="wa-webhook-url"
                  readOnly
                  value={webhookUrl}
                  className="bg-slate-800 border-slate-700 text-slate-300 font-mono text-sm"
                />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t('settings.whatsapp.copyWebhook')}
                  onClick={handleCopyWebhookUrl}
                  className="shrink-0 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800"
                >
                  <Copy className="size-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('settings.whatsapp.saving')}
              </>
            ) : (
              t('settings.whatsapp.saveButton')
            )}
          </Button>
          <Button
            variant="outline"
            onClick={handleTestConnection}
            disabled={testing || !config}
            className="border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800"
          >
            {testing ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('settings.whatsapp.testing')}
              </>
            ) : (
              <>
                <Zap className="size-4" />
                {t('settings.whatsapp.testButton')}
              </>
            )}
          </Button>
        </div>

        {config && (
          <div className="rounded-xl border border-red-950 bg-red-950/10 p-4">
            <h3 className="text-sm font-semibold text-red-300">
              {t('settings.whatsapp.dangerTitle')}
            </h3>
            <p className="mt-1 text-sm text-slate-400">
              {t('settings.whatsapp.dangerDesc')}
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setResetDialogOpen(true)}
              disabled={resetting}
              className="mt-3 text-red-400 hover:bg-red-950/40 hover:text-red-300"
            >
              {resetting ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {t('settings.whatsapp.resetting')}
                </>
              ) : (
                <>
                  <RotateCcw className="size-4" aria-hidden />
                  {t('settings.whatsapp.resetButton')}
                </>
              )}
            </Button>
          </div>
        )}
      </div>

      {/* Setup Instructions Sidebar */}
      <div>
        <Card className="bg-slate-900 border-slate-700 ring-0 ring-transparent">
          <CardHeader>
            <CardTitle className="text-white text-base">{t('settings.whatsapp.instructionsCardTitle')}</CardTitle>
            <CardDescription className="text-slate-400">
              {t('settings.whatsapp.instructionsCardDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Accordion>
              <AccordionItem className="border-slate-700">
                <AccordionTrigger className="text-slate-300 hover:text-white hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">1</span>
                    {t('settings.whatsapp.step1Title')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-slate-400">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('settings.whatsapp.step1Desc1')} <span className="text-primary">{t('settings.whatsapp.step1Desc2')}</span></li>
                    <li>{t('settings.whatsapp.step1Desc3')}</li>
                    <li>{t('settings.whatsapp.step1Desc4')}</li>
                    <li>{t('settings.whatsapp.step1Desc5')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-slate-700">
                <AccordionTrigger className="text-slate-300 hover:text-white hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">2</span>
                    {t('settings.whatsapp.step2Title')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-slate-400">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('settings.whatsapp.step2Desc1')}</li>
                    <li>{t('settings.whatsapp.step2Desc2')}</li>
                    <li>{t('settings.whatsapp.step2Desc3')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-slate-700">
                <AccordionTrigger className="text-slate-300 hover:text-white hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">3</span>
                    {t('settings.whatsapp.step3Title')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-slate-400">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('settings.whatsapp.step3Desc1')}</li>
                    <li>{t('settings.whatsapp.step3Desc2')}</li>
                    <li>{t('settings.whatsapp.step3Desc3')}</li>
                    <li>{t('settings.whatsapp.step3Desc4')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-slate-700">
                <AccordionTrigger className="text-slate-300 hover:text-white hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">4</span>
                    {t('settings.whatsapp.step4Title')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-slate-400">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('settings.whatsapp.step4Desc1')}</li>
                    <li>{t('settings.whatsapp.step4Desc2')}</li>
                    <li>{t('settings.whatsapp.step4Desc3')}</li>
                    <li>{t('settings.whatsapp.step4Desc4')}</li>
                    <li>{t('settings.whatsapp.step4Desc5')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>
            </Accordion>

            <div className="mt-4 pt-4 border-t border-slate-700">
              <a
                href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:text-primary/80 transition-colors"
              >
                <ExternalLink className="size-3.5" />
                {t('settings.whatsapp.documentationLink')}
              </a>
            </div>
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        open={resetDialogOpen}
        onOpenChange={setResetDialogOpen}
        title={t('settings.whatsapp.resetConfirmTitle')}
        description={t('settings.whatsapp.confirmReset')}
        confirmLabel={t('settings.whatsapp.resetButton')}
        onConfirm={handleReset}
        busy={resetting}
      />
    </div>
  );
}
