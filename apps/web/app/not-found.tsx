import type { Metadata } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import NotFoundBody from "@/components/ui/NotFoundBody";
import "./globals.css";

// Every URL that matches no page (/fr/unknown, /en/a/b, /missing.txt…) lands here with HTTP 404.
// It is outside the locale layout, so it brings its own <html>, fonts and styles.
const heading = localFont({ src: "./fonts/plus-jakarta-sans-latin-var.woff2", weight: "200 800", variable: "--font-heading", display: "swap" });
const body = localFont({ src: "./fonts/inter-latin-var.woff2", weight: "100 900", variable: "--font-body", display: "swap" });

export const metadata: Metadata = {
  title: "Page introuvable · Page not found | GoBert",
  robots: { index: false, follow: true },
};

export default async function RootNotFound() {
  // Set by the next-intl middleware for /fr/… and /en/… URLs; absent for files like /missing.txt.
  const requested = (await headers()).get("x-next-intl-locale");
  const locale = requested === "fr" || requested === "en" ? requested : null;
  return (
    <html lang={locale ?? "fr"} className={`${heading.variable} ${body.variable}`}>
      <body className="bg-ivory text-charcoal antialiased">
        <NotFoundBody locale={locale} />
      </body>
    </html>
  );
}
