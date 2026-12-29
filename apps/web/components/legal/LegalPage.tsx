import Link from "next/link";
import { FileWarning, Mail } from "lucide-react";
import AppShell from "@/components/ui/AppShell";
import { DRAFT_BANNER, LEGAL_LABELS, legalDoc, type LegalKind } from "@/lib/legal";
import { SUPPORT_EMAIL, type Locale } from "@/lib/site";

/** Both languages, whatever the page language: the review warning must never be missed. */
export function DraftBanner({ locale }: { locale: Locale }) {
  const order: Locale[] = locale === "en" ? ["en", "fr"] : ["fr", "en"];
  return (
    <div role="note" data-testid="legal-draft-banner" className="rounded-3xl border-2 border-orange bg-orange/10 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <FileWarning className="mt-0.5 h-6 w-6 shrink-0 text-orange-dark" aria-hidden />
        <div className="space-y-2">
          {order.map((l) => (
            <p key={l} lang={l} className="text-sm text-charcoal">
              <strong className="font-bold">{DRAFT_BANNER[l].title}.</strong> {DRAFT_BANNER[l].body}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function LegalPage({ kind, locale }: { kind: LegalKind; locale: Locale }) {
  const doc = legalDoc(kind, locale);
  const labels = LEGAL_LABELS[locale];
  const other: LegalKind = kind === "privacy" ? "terms" : "privacy";
  return (
    <AppShell title={doc.title} back="">
      <article className="mx-auto max-w-3xl space-y-6">
        <DraftBanner locale={locale} />
        <header>
          <h2 className="text-3xl font-extrabold tracking-tight text-forest">{doc.title}</h2>
          <p className="mt-1 text-sm text-charcoal/55">
            {labels.updated}
            {locale === "fr" ? " : " : ": "}
            {doc.updated}
          </p>
        </header>
        <div className="space-y-3 text-charcoal/80">
          {doc.intro.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
        {doc.sections.map((s) => (
          <section key={s.title} className="rounded-3xl border border-grey bg-white p-5 sm:p-6">
            <h3 className="text-lg font-bold text-forest">{s.title}</h3>
            {s.paragraphs?.map((p) => (
              <p key={p} className="mt-3 text-sm leading-relaxed text-charcoal/80">
                {p}
              </p>
            ))}
            {s.items && (
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-charcoal/80 marker:text-green">
                {s.items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
        <footer className="flex flex-col gap-3 rounded-3xl bg-forest p-5 text-white sm:flex-row sm:items-center sm:justify-between">
          <a href={`mailto:${SUPPORT_EMAIL}`} className="inline-flex items-center gap-2 font-semibold !text-white hover:underline">
            <Mail className="h-4 w-4" aria-hidden /> {SUPPORT_EMAIL}
          </a>
          <Link href={`/${locale}/${other}`} className="font-semibold !text-orange hover:underline">
            {labels.otherDoc[kind]}
          </Link>
        </footer>
      </article>
    </AppShell>
  );
}
