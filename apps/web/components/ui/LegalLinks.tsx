"use client";
import Link from "next/link";
import { useLocale } from "next-intl";
import { LEGAL_LABELS } from "@/lib/legal";
import { SUPPORT_EMAIL, asLocale } from "@/lib/site";
import { cx } from "./primitives";

/** Privacy · Terms · support e-mail. Used in the sidebar, the partners page footer and sign-up. */
export default function LegalLinks({ className, email = true, tone = "light" }: { className?: string; email?: boolean; tone?: "light" | "dark" }) {
  const locale = asLocale(useLocale());
  const labels = LEGAL_LABELS[locale];
  const link = cx("font-semibold hover:underline", tone === "dark" ? "!text-white/80 hover:!text-white" : "text-charcoal/55 hover:text-green");
  return (
    <nav aria-label={labels.legal} className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs", className)}>
      <Link href={`/${locale}/privacy`} className={link}>
        {labels.privacy}
      </Link>
      <Link href={`/${locale}/terms`} className={link}>
        {labels.terms}
      </Link>
      {email && (
        <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>
          {SUPPORT_EMAIL}
        </a>
      )}
    </nav>
  );
}
