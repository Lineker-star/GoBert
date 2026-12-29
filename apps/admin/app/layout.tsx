import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Fonts live in the repo (app/fonts, SIL Open Font License): builds no longer download them from
// Google, which sometimes failed with "Cannot read properties of null (reading '1')".
const jakarta = localFont({ src: "./fonts/plus-jakarta-sans-latin-var.woff2", weight: "200 800", variable: "--font-jakarta", display: "swap" });
const inter = localFont({ src: "./fonts/inter-latin-var.woff2", weight: "100 900", variable: "--font-inter", display: "swap" });

// Rendered per request so that its scripts carry that request's CSP nonce (middleware.ts).
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "GoBert Admin", template: "%s · GoBert Admin" },
  description: "GoBert administration console — verification of riders and service providers.",
  icons: { icon: `${process.env.ADMIN_BASE_PATH ?? ""}/favicon-48.png` },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr" className={`${jakarta.variable} ${inter.variable}`}>
      <body>{children}</body>
    </html>
  );
}
