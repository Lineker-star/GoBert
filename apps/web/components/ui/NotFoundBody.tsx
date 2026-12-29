import NotFoundCard from "./NotFoundCard";
import { Logo } from "./brand";
import type { Locale } from "@/lib/site";

/** Body of the root 404 page: one card in the URL's language, or both when there is none. */
export default function NotFoundBody({ locale }: { locale: Locale | null }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col items-center justify-center gap-6 px-4 py-10">
      <Logo href={`/${locale ?? "fr"}`} className="h-10" />
      {locale ? (
        <NotFoundCard locale={locale} />
      ) : (
        <>
          <NotFoundCard locale="fr" />
          <NotFoundCard locale="en" compact />
        </>
      )}
    </main>
  );
}
