import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { AuthProvider } from "@/lib/auth";
import { CityProvider } from "@/lib/city";
import ServiceWorkerRegistrar from "@/components/ServiceWorkerRegistrar";
import OfflineBanner from "@/components/home/OfflineBanner";
import MaintenanceBanner from "@/components/MaintenanceBanner";
import "../globals.css";

// Fonts live in the repo (app/fonts, SIL Open Font License): builds no longer download them from
// Google, which sometimes failed with "Cannot read properties of null (reading '1')".
const heading = localFont({ src: "../fonts/plus-jakarta-sans-latin-var.woff2", weight: "200 800", variable: "--font-heading", display: "swap" });
const body = localFont({ src: "../fonts/inter-latin-var.woff2", weight: "100 900", variable: "--font-body", display: "swap" });

const locales = ["fr", "en"];

// Every page is rendered per request so that its scripts carry that request's CSP nonce
// (middleware.ts, lib/csp.ts). A page built in advance would have no nonce and be blocked.
export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: "#087C55",
};

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const fr = locale !== "en";
  const title = fr ? "GoBert — Transport et logistique au Cameroun" : "GoBert — Transport and logistics in Cameroon";
  const description = fr
    ? "Motos, taxis, tricycles, camions, location de véhicules et livraison express dans les villes du Cameroun. Prestataires vérifiés."
    : "Motorbikes, taxis, tricycles, trucks, vehicle rental and express delivery in towns across Cameroon. Verified providers.";
  return {
    metadataBase: new URL("https://gobert.online"),
    title: { template: "%s | GoBert", default: title },
    description,
    keywords: ["GoBert", "Cameroun", "Yaoundé", "Douala", "Bertoua", "moto", "taxi", "transport", "livraison", "location"],
    applicationName: "GoBert",
    alternates: { languages: { fr: "/fr", en: "/en" } },
    openGraph: {
      type: "website",
      locale: fr ? "fr_CM" : "en_CM",
      siteName: "GoBert",
      title,
      description,
      images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "GoBert — Move. Connect. Go." }],
    },
    twitter: { card: "summary_large_image", title, description, images: ["/og-image.jpg"] },
    icons: {
      icon: [
        { url: "/favicon-48.png", sizes: "48x48", type: "image/png" },
        { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      ],
      apple: "/apple-touch-icon.png",
    },
    manifest: "/manifest.webmanifest",
    appleWebApp: { capable: true, title: "GoBert", statusBarStyle: "default" },
  };
}

export default async function LocaleLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!locales.includes(locale)) notFound();
  const messages = await getMessages();
  return (
    <html lang={locale} className={`${heading.variable} ${body.variable}`} suppressHydrationWarning>
      <body className="bg-ivory text-charcoal antialiased">
        <NextIntlClientProvider messages={messages}>
          <ServiceWorkerRegistrar />
          <AuthProvider>
            <CityProvider>
              <OfflineBanner />
              <MaintenanceBanner />
              {children}
            </CityProvider>
          </AuthProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
