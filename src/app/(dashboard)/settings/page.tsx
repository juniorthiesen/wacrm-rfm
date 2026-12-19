'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Settings, MessageSquare, Tag, User, Palette, BarChart2, ShoppingCart, Sparkles, Mail, LifeBuoy } from 'lucide-react';
import { openHelp } from '@/components/layout/help-dialog';
import { useTranslation } from '@/hooks/use-translation';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { WhatsAppConfig } from '@/components/settings/whatsapp-config';
import { TemplateManager } from '@/components/settings/template-manager';
import { TagManager } from '@/components/settings/tag-manager';
import { ProfileForm } from '@/components/settings/profile-form';
import { PasswordForm } from '@/components/settings/password-form';
import { SessionsCard } from '@/components/settings/sessions-card';
import { AppearancePanel } from '@/components/settings/appearance-panel';
import { MetaAdsPanel } from '@/components/settings/meta-ads-panel';
import { WooCommercePanel } from '@/components/settings/woocommerce-panel';
import { AiAgentPanel } from '@/components/settings/ai-agent-panel';
import { EmailPanel } from '@/components/settings/email-panel';

const TAB_VALUES = [
  'profile',
  'whatsapp',
  'templates',
  'tags',
  'appearance',
  'meta-ads',
  'woocommerce',
  'ai-agent',
  'email',
] as const;
type TabValue = (typeof TAB_VALUES)[number];

function isTabValue(v: string | null): v is TabValue {
  return !!v && (TAB_VALUES as readonly string[]).includes(v);
}

export default function SettingsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useTranslation();

  // The URL is the single source of truth for the active tab — no
  // local state, no sync effect. A previous revision duplicated this
  // into `useState` + a sync effect, which tripped React 19's
  // set-state-in-effect rule and was also redundant.
  const queryTab = searchParams.get('tab');
  const tab: TabValue = isTabValue(queryTab) ? queryTab : 'profile';

  const onChange = (next: TabValue) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', next);
    router.replace(`/settings?${params.toString()}`, { scroll: false });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">{t("settings.title")}</h1>
          <p className="text-sm text-slate-400 mt-1">
            {t("settings.subtitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={openHelp}
          className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 text-sm font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white lg:min-h-9"
        >
          <LifeBuoy className="size-4" aria-hidden />
          {t("nav.help")}
        </button>
      </div>

      <Tabs value={tab} onValueChange={(v) => onChange(v as TabValue)}>
        <TabsList className="flex h-auto max-w-full flex-wrap justify-start gap-1 overflow-x-auto bg-slate-900 border border-slate-700 p-1">
          <TabsTrigger
            value="profile"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <User className="size-4" />
            {t("settings.tabs.profile")}
          </TabsTrigger>
          <TabsTrigger
            value="whatsapp"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <Settings className="size-4" />
            {t("settings.tabs.whatsapp")}
          </TabsTrigger>
          <TabsTrigger
            value="templates"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <MessageSquare className="size-4" />
            {t("settings.tabs.templates")}
          </TabsTrigger>
          <TabsTrigger
            value="tags"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <Tag className="size-4" />
            {t("settings.tabs.tags")}
          </TabsTrigger>
          <TabsTrigger
            value="appearance"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <Palette className="size-4" />
            {t("settings.tabs.appearance")}
          </TabsTrigger>
          <TabsTrigger
            value="meta-ads"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <BarChart2 className="size-4" />
            {t("settings.tabs.metaAds")}
          </TabsTrigger>
          <TabsTrigger
            value="woocommerce"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <ShoppingCart className="size-4" />
            {t("settings.tabs.wooCommerce")}
          </TabsTrigger>
          <TabsTrigger
            value="ai-agent"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <Sparkles className="size-4" />
            {t("settings.tabs.aiAgent")}
          </TabsTrigger>
          <TabsTrigger
            value="email"
            className="min-h-11 data-active:bg-slate-800 data-active:text-primary text-slate-300 lg:min-h-9"
          >
            <Mail className="size-4" />
            E-mail
          </TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="space-y-6">
          <ProfileForm />
          <PasswordForm />
          <SessionsCard />
        </TabsContent>

        <TabsContent value="whatsapp">
          <WhatsAppConfig />
        </TabsContent>

        <TabsContent value="templates">
          <TemplateManager />
        </TabsContent>

        <TabsContent value="tags">
          <TagManager />
        </TabsContent>

        <TabsContent value="appearance">
          <AppearancePanel />
        </TabsContent>

        <TabsContent value="meta-ads">
          <MetaAdsPanel />
        </TabsContent>

        <TabsContent value="woocommerce">
          <WooCommercePanel />
        </TabsContent>

        <TabsContent value="ai-agent">
          <AiAgentPanel />
        </TabsContent>

        <TabsContent value="email">
          <EmailPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
