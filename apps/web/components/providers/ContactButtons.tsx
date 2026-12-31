"use client";
// Call / WhatsApp buttons for a provider. Numbers are never in the directory: a registered user
// asks for one provider's number when they tap (the database limits and logs these requests).
// When a number is already known (owner view, demo mode) the buttons link to it directly.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { MessageCircle, Phone } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { revealProviderContact } from "@/lib/api";
import { ApiError } from "@/lib/api-error";
import { whatsappLink } from "@/lib/format";
import type { PublicProvider } from "@/lib/mock-store";

type Props = { provider: PublicProvider; size?: "sm" | "lg"; variant?: "outline" | "soft"; labels?: boolean };

export function canContact(p: PublicProvider) {
  return !!(p.phone || p.whatsapp || p.has_phone || p.has_whatsapp);
}

export function ContactButtons({ provider: p, size = "sm", variant = "outline", labels = false }: Props) {
  const t = useTranslations();
  const [busy, setBusy] = useState<"phone" | "whatsapp" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showPhone = !!(p.phone || p.has_phone);
  const showWhatsapp = !!(p.whatsapp || p.has_whatsapp);
  if (!showPhone && !showWhatsapp) return null;

  const open = (kind: "phone" | "whatsapp", number: string) => {
    window.location.href = kind === "phone" ? `tel:${number}` : whatsappLink(number, t("directory.whatsappText"));
  };

  const ask = async (kind: "phone" | "whatsapp") => {
    const known = kind === "phone" ? p.phone : p.whatsapp;
    if (known) return open(kind, known);
    setBusy(kind);
    setError(null);
    try {
      const c = await revealProviderContact(p.id);
      const number = kind === "phone" ? c?.phone : c?.whatsapp;
      if (number) open(kind, number);
      else setError(t("directory.appOnly"));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429 ? t("errors.rateLimited") : t("common.retry"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {showPhone && (
        <Button size={size} variant={variant} loading={busy === "phone"} onClick={() => ask("phone")} aria-label={t("common.call")}>
          <Phone className={size === "lg" ? "w-5 h-5" : "h-4 w-4"} />
          {labels && ` ${t("common.call")}`}
        </Button>
      )}
      {showWhatsapp && (
        <Button size={size} variant={variant} loading={busy === "whatsapp"} onClick={() => ask("whatsapp")} aria-label="WhatsApp">
          <MessageCircle className={size === "lg" ? "w-5 h-5" : "h-4 w-4"} />
          {labels && " WhatsApp"}
        </Button>
      )}
      {error && (
        <p role="alert" className="basis-full text-[11px] text-red-600">
          {error}
        </p>
      )}
    </>
  );
}
