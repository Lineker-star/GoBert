import type { Metadata } from "next";
import LegalPage from "@/components/legal/LegalPage";
import { legalDoc } from "@/lib/legal";
import { asLocale } from "@/lib/site";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const doc = legalDoc("privacy", asLocale((await params).locale));
  return { title: doc.title, description: doc.description, alternates: { languages: { fr: "/fr/privacy", en: "/en/privacy" } } };
}

export default async function PrivacyPage({ params }: Props) {
  return <LegalPage kind="privacy" locale={asLocale((await params).locale)} />;
}
