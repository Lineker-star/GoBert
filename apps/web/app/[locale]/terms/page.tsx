import type { Metadata } from "next";
import LegalPage from "@/components/legal/LegalPage";
import { legalDoc } from "@/lib/legal";
import { asLocale } from "@/lib/site";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const doc = legalDoc("terms", asLocale((await params).locale));
  return { title: doc.title, description: doc.description, alternates: { languages: { fr: "/fr/terms", en: "/en/terms" } } };
}

export default async function TermsPage({ params }: Props) {
  return <LegalPage kind="terms" locale={asLocale((await params).locale)} />;
}
