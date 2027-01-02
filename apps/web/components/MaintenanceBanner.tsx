"use client";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Megaphone } from "lucide-react";
import { USE_MOCKS } from "@/lib/api";
import { supabase } from "@/lib/supabase";

type Flags = { maintenance?: { enabled?: boolean; message_fr?: string; message_en?: string } };

/**
 * The information banner an admin turns on in the console (Système). Read from public_flags()
 * on load and every minute while the page is visible; nothing shows when it is off or unreachable.
 * The text is plain text from the database (React escapes it).
 */
export default function MaintenanceBanner() {
  const t = useTranslations();
  const locale = useLocale();
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (USE_MOCKS) return;
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      const { data, error } = await supabase.rpc("public_flags");
      if (!alive || error) return;
      const m = (data as Flags | null)?.maintenance;
      const msg = m?.enabled ? (locale === "en" ? m.message_en || m.message_fr : m.message_fr) : "";
      setText(msg ? msg : null);
    };
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [locale]);

  if (!text) return null;
  return (
    <div role="status" className="flex items-start gap-2 bg-orange px-4 py-2 text-sm font-semibold text-white">
      <Megaphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>
        <span className="sr-only">{t("maintenance.label")}: </span>
        {text}
      </span>
    </div>
  );
}
