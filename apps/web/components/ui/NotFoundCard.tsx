import Link from "next/link";
import { Bot, Home, Mail, Users } from "lucide-react";
import { SUPPORT_EMAIL, type Locale } from "@/lib/site";

export const NOT_FOUND_COPY = {
  fr: {
    title: "Page introuvable",
    body: "Cette page n'existe pas ou a été déplacée. Vérifiez l'adresse, ou continuez depuis l'un de ces liens.",
    home: "Accueil",
    directory: "Annuaire des prestataires",
    help: "Aide",
    contact: "Besoin d'aide ? Écrivez-nous :",
  },
  en: {
    title: "Page not found",
    body: "This page does not exist or has moved. Check the address, or carry on from one of these links.",
    home: "Home",
    directory: "Provider directory",
    help: "Help",
    contact: "Need help? Write to us:",
  },
} as const;

/** Branded 404 content (no hooks: used inside and outside the locale layout). */
export default function NotFoundCard({ locale, compact }: { locale: Locale; compact?: boolean }) {
  const c = NOT_FOUND_COPY[locale];
  const links = [
    { href: `/${locale}`, label: c.home, icon: Home, tone: "bg-green !text-white hover:bg-green-dark" },
    { href: `/${locale}/directory`, label: c.directory, icon: Users, tone: "bg-forest !text-white hover:bg-charcoal" },
    { href: `/${locale}/assistant`, label: c.help, icon: Bot, tone: "bg-orange !text-white hover:bg-orange-dark" },
  ];
  return (
    <section lang={locale} data-testid="not-found" className="rounded-[2rem] border border-grey bg-white p-6 text-center shadow-sm sm:p-10">
      {!compact && (
        <p className="font-heading text-6xl font-extrabold tracking-tight text-green" aria-hidden>
          4<span className="text-orange">0</span>4
        </p>
      )}
      <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-forest sm:text-3xl">{c.title}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-charcoal/65">{c.body}</p>
      <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
        {links.map(({ href, label, icon: Icon, tone }) => (
          <Link key={href} href={href} className={`inline-flex h-11 items-center justify-center gap-2 rounded-2xl px-5 text-sm font-bold transition ${tone}`}>
            <Icon className="h-4 w-4" aria-hidden /> {label}
          </Link>
        ))}
      </div>
      <p className="mt-6 text-xs text-charcoal/55">
        {c.contact}{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="inline-flex items-center gap-1 font-semibold text-green hover:underline">
          <Mail className="h-3.5 w-3.5" aria-hidden /> {SUPPORT_EMAIL}
        </a>
      </p>
    </section>
  );
}
