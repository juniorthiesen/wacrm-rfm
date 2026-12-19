"use client";

import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";

import { useTheme } from "@/hooks/use-theme";
import { useTranslation } from "@/hooks/use-translation";
import { THEMES, type ThemeId } from "@/lib/themes";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  readBusinessName,
  writeBusinessName,
} from "@/components/layout/business-name";

/**
 * Appearance panel — business name, color-theme picker and language
 * selector (per user, device-scoped; PT-BR is the product default).
 *
 * Theme/language apply + persist immediately. All color themes are
 * dark by design (long inbox sessions) — there is no light theme to
 * offer; the accent is the identity lever (F28).
 */
export function AppearancePanel() {
  const { theme, setTheme } = useTheme();
  const { locale, setLocale, t } = useTranslation();
  const [businessName, setBusinessName] = useState("");

  useEffect(() => {
    // Device-scoped value read after mount to avoid hydration mismatch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBusinessName(readBusinessName());
  }, []);

  const saveBusinessName = () => {
    writeBusinessName(businessName);
    toast.success(t("settings.appearance.businessSaved"));
  };

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-white">
          {t("settings.appearance.businessTitle")}
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          {t("settings.appearance.businessSubtitle")}
        </p>
      </div>
      <div className="flex max-w-md flex-wrap items-end gap-2">
        <div className="min-w-56 flex-1 space-y-2">
          <Label htmlFor="business-name" className="text-slate-300">
            {t("settings.appearance.businessTitle")}
          </Label>
          <Input
            id="business-name"
            value={businessName}
            onChange={(e) => setBusinessName(e.target.value)}
            placeholder={t("settings.appearance.businessPlaceholder")}
            maxLength={48}
            className="border-slate-700 bg-slate-800 text-white placeholder:text-slate-400"
          />
        </div>
        <Button
          type="button"
          onClick={saveBusinessName}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          {t("settings.appearance.businessSave")}
        </Button>
        {businessName && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setBusinessName("");
              writeBusinessName("");
            }}
            className="text-slate-400 hover:text-white"
          >
            {t("settings.appearance.businessClear")}
          </Button>
        )}
      </div>

      <div className="my-8 space-y-4 border-t border-slate-800 pt-8">
        <div>
          <h2 className="text-lg font-semibold text-white">{t("settings.appearance.themeTitle")}</h2>
          <p className="mt-1 text-sm text-slate-400">
            {t("settings.appearance.themeSubtitle")}
          </p>
          <p className="mt-1 text-sm text-slate-400">
            {t("settings.appearance.lightNote")}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {THEMES.map((tItem) => (
            <ThemeCard
              key={tItem.id}
              id={tItem.id}
              name={t(`settings.appearance.themes.${tItem.id}.name`)}
              tagline={t(`settings.appearance.themes.${tItem.id}.tagline`)}
              swatch={tItem.swatch}
              isActive={tItem.id === theme}
              onPick={() => setTheme(tItem.id)}
              activeLabel={t("settings.appearance.active")}
              useThemeLabel={t("settings.appearance.useTheme")}
            />
          ))}
        </div>
      </div>

      <div className="my-8 space-y-4 border-t border-slate-800 pt-8">
        <div>
          <h2 className="text-lg font-semibold text-white">{t("settings.appearance.langTitle")}</h2>
          <p className="mt-1 text-sm text-slate-400">
            {t("settings.appearance.langSubtitle")}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <LanguageCard
            code="PT"
            label={t("settings.appearance.ptLabel")}
            description={t("settings.appearance.ptDesc")}
            isActive={locale === "pt-BR"}
            activeLabel={t("settings.appearance.active")}
            onPick={() => setLocale("pt-BR")}
          />
          <LanguageCard
            code="EN"
            label={t("settings.appearance.enLabel")}
            description={t("settings.appearance.enDesc")}
            isActive={locale === "en"}
            activeLabel={t("settings.appearance.active")}
            onPick={() => setLocale("en")}
          />
        </div>
      </div>
    </section>
  );
}

function LanguageCard({
  code,
  label,
  description,
  isActive,
  activeLabel,
  onPick,
}: {
  code: string;
  label: string;
  description: string;
  isActive: boolean;
  activeLabel: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={isActive}
      className={cn(
        "flex min-h-11 flex-col gap-3 rounded-lg border bg-card p-4 text-left transition-colors",
        isActive
          ? "border-primary/60 ring-2 ring-primary/40"
          : "border-slate-800 hover:border-slate-700 hover:bg-slate-800/40",
      )}
    >
      <div className="flex items-center justify-between">
        <span
          aria-hidden
          className="rounded-md bg-slate-800 px-2 py-1 text-xs font-bold tracking-wider text-slate-200"
        >
          {code}
        </span>
        {isActive && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
            <Check className="h-3 w-3" aria-hidden />
            {activeLabel}
          </span>
        )}
      </div>
      <div>
        <div className="text-sm font-semibold text-white">{label}</div>
        <div className="mt-1 text-xs text-slate-400">{description}</div>
      </div>
    </button>
  );
}

function ThemeCard({
  id,
  name,
  tagline,
  swatch,
  isActive,
  onPick,
  activeLabel,
  useThemeLabel,
}: {
  id: ThemeId;
  name: string;
  tagline: string;
  swatch: string;
  isActive: boolean;
  onPick: () => void;
  activeLabel: string;
  useThemeLabel: string;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={isActive}
      aria-label={`${useThemeLabel}: ${name}`}
      className={cn(
        "flex min-h-11 flex-col gap-3 rounded-lg border bg-card p-4 text-left transition-colors",
        isActive
          ? "border-primary/60 ring-2 ring-primary/40"
          : "border-slate-800 hover:border-slate-700 hover:bg-slate-800/40",
      )}
    >
      <div className="flex items-center justify-between">
        <span
          aria-hidden
          className="h-8 w-8 shrink-0 rounded-full"
          style={{
            background: swatch,
            boxShadow: "inset 0 0 0 1px oklch(1 0 0 / 0.15)",
          }}
        />
        {isActive && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
            <Check className="h-3 w-3" aria-hidden />
            {activeLabel}
          </span>
        )}
      </div>
      <div>
        <div className="text-sm font-semibold text-white">{name}</div>
        <div className="mt-1 text-xs leading-relaxed text-slate-400">
          {tagline}
        </div>
      </div>
      <div
        className="mt-1 flex h-2 overflow-hidden rounded-full"
        aria-hidden
      >
        <span className="flex-1" style={{ background: swatch }} />
        <span className="w-3 bg-slate-700" />
        <span className="w-3 bg-slate-800" />
        <span className="w-3 bg-slate-900" />
      </div>
      <span className="sr-only">Theme id: {id}</span>
    </button>
  );
}
