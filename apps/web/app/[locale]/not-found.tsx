import type { Metadata } from "next";
import { getLocale } from "next-intl/server";
import AppShell from "@/components/ui/AppShell";
import NotFoundCard, { NOT_FOUND_COPY } from "@/components/ui/NotFoundCard";
import { asLocale } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const locale = asLocale(await getLocale());
  return { title: NOT_FOUND_COPY[locale].title, robots: { index: false, follow: true } };
}

/**
 * Branded 404 when a page under /fr or /en calls notFound() (e.g. an unknown provider). URLs that
 * match no page at all are answered by app/not-found.tsx with status 404.
 */
export default async function LocaleNotFound() {
  const locale = asLocale(await getLocale());
  return (
    <AppShell>
      <div className="mx-auto max-w-2xl py-6 sm:py-12">
        <NotFoundCard locale={locale} />
      </div>
    </AppShell>
  );
}
