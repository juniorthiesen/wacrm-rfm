"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, LifeBuoy } from "lucide-react";
import { useTranslation } from "@/hooks/use-translation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Event any component can dispatch to open help (sidebar, palette, WhatsApp config). */
export const OPEN_HELP_EVENT = "wacrm:open-help";

export function openHelp() {
  window.dispatchEvent(new Event(OPEN_HELP_EVENT));
}

/**
 * In-app help (F5/F6): explains the three automation doors and where to
 * configure WhatsApp, without leaving the app. Mounted once by the
 * sidebar; opened via the Ajuda item, Cmd+K, or contextual links.
 */
export function HelpDialog() {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_HELP_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_HELP_EVENT, onOpen);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="border-slate-700 bg-slate-900 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-white">
            <LifeBuoy className="size-5 text-primary" aria-hidden />
            {t("help.title")}
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            {t("help.subtitle")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 text-sm leading-relaxed text-slate-300">
          <section>
            <h3 className="mb-2 font-semibold text-white">
              {t("help.automateTitle")}
            </h3>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>{t("help.automations")}</li>
              <li>{t("help.flows")}</li>
              <li>{t("help.aiAgent")}</li>
            </ul>
          </section>

          <section>
            <h3 className="mb-2 font-semibold text-white">
              {t("help.whatsappTitle")}
            </h3>
            <p>{t("help.whatsapp")}</p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <Link
                href="/settings?tab=whatsapp"
                onClick={() => setOpen(false)}
                className="font-medium text-primary hover:text-primary/80"
              >
                {t("help.whatsappLink")}
              </Link>
              <Link
                href="/settings?tab=templates"
                onClick={() => setOpen(false)}
                className="font-medium text-primary hover:text-primary/80"
              >
                {t("help.templatesLink")}
              </Link>
              <a
                href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:text-primary/80"
              >
                {t("help.docsLink")}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </div>
          </section>

          <section>
            <h3 className="mb-2 font-semibold text-white">
              {t("help.shortcutsTitle")}
            </h3>
            <p className="flex items-center gap-2">
              <kbd className="rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-200">
                Ctrl/⌘ K
              </kbd>
              {t("help.shortcutSearch")}
            </p>
          </section>
        </div>

        <DialogFooter className="border-slate-700 bg-slate-900">
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            className="border-slate-700 text-slate-300 hover:bg-slate-800"
          >
            {t("help.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
