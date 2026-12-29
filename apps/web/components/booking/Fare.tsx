"use client";
import { Moon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { cx } from "@/components/ui/primitives";
import { formatXAF } from "@/lib/format";
import type { TripQuote } from "@/lib/fares";

/** Placeholder while the server prices the trip: never a number that could change. */
export function PriceSkeleton({ className }: { className?: string }) {
  const t = useTranslations();
  return (
    <span className={cx("inline-flex items-center", className)} role="status">
      <span aria-hidden className="inline-block h-4 w-16 animate-pulse rounded-md bg-charcoal/10" />
      <span className="sr-only">{t("fare.pricing")}</span>
    </span>
  );
}

export function NightBadge({ className }: { className?: string }) {
  const t = useTranslations();
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full bg-forest px-2 py-0.5 text-[11px] font-bold text-white", className)} title={t("fare.nightHint")}>
      <Moon aria-hidden className="h-3 w-3" /> {t("fare.nightBadge")}
    </span>
  );
}

/** The quote's line items, as computed by the server. */
export function FareBreakdown({ quote }: { quote: TripQuote }) {
  const t = useTranslations();
  const locale = useLocale();
  return (
    <details className="text-xs text-charcoal/60">
      <summary className="cursor-pointer font-semibold">{t("fare.breakdown")}</summary>
      <dl className="mt-2 space-y-1">
        {quote.items.map((i) => (
          <div key={i.code} className="flex justify-between gap-3">
            <dt>{t(`fare.items.${i.code}`)}</dt>
            <dd className="font-semibold tabular-nums">{formatXAF(i.amount_xaf, locale)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-3 border-t border-grey pt-1 font-bold text-charcoal">
          <dt>{t("fare.items.total")}</dt>
          <dd className="tabular-nums">{formatXAF(quote.total_xaf, locale)}</dd>
        </div>
      </dl>
    </details>
  );
}
