import createNextIntlPlugin from "next-intl/plugin";
import bundleAnalyzer from "@next/bundle-analyzer";
import { fileURLToPath } from "url";

const withNextIntl = createNextIntlPlugin("./i18n.ts");
const withBundleAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === "true" });

const isDev = process.env.NODE_ENV !== "production";
const supabaseHost = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").host;
  } catch {
    return "";
  }
})();
// Plain http only for a database on this machine (the Test Lab); anything else stays https.
const localDb = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(supabaseHost);
const sb = supabaseHost ? (localDb ? `http://${supabaseHost} ws://${supabaseHost}` : `https://${supabaseHost} wss://${supabaseHost}`) : "";

// Optional replacements for the public map services (see lib/map-services.ts).
const origin = (url) => {
  try {
    return new URL(String(url).replace(/[{}]/g, "")).origin;
  } catch {
    return "";
  }
};
const mapOrigins = [
  process.env.NEXT_PUBLIC_TILE_URL,
  process.env.NEXT_PUBLIC_OSRM_URL,
  process.env.NEXT_PUBLIC_PHOTON_URL,
  process.env.NEXT_PUBLIC_NOMINATIM_URL,
].map(origin).filter(Boolean).join(" ");

// Content-Security-Policy: only the services the app really uses.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com${isDev ? " 'unsafe-eval'" : ""}`,
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://i.pravatar.cc ${mapOrigins} ${supabaseHost ? `${localDb ? "http" : "https"}://${supabaseHost}` : ""}`,
  "font-src 'self' data:",
  `connect-src 'self' ${sb} ${mapOrigins} https://router.project-osrm.org https://nominatim.openstreetmap.org https://photon.komoot.io https://tile.openstreetmap.org https://challenges.cloudflare.com${isDev ? " ws: http://localhost:*" : ""}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "geolocation=(self), camera=(self), microphone=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // No Next.js "N" badge in the corner while developing.
  devIndicators: false,
  // This app has its own lockfile; don't let Next guess the monorepo root.
  outputFileTracingRoot: fileURLToPath(new URL(".", import.meta.url)),
  // Lets a second instance (e.g. CI or a preview build) run without clobbering the dev server's .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  images: {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 60 * 60 * 24 * 7,
    remotePatterns: [
      { protocol: "https", hostname: "i.pravatar.cc" },
      { protocol: "https", hostname: "tile.openstreetmap.org" },
    ],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Static brand images and icons rarely change: cache them for a week on phones and the CDN.
      { source: "/brand/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }] },
      { source: "/:icon(icon-192.png|icon-512.png|icon-maskable.png|apple-touch-icon.png|favicon-48.png|og-image.jpg)", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }] },
      // The Android app: correct type, so phones offer to install it, and never a stale copy.
      {
        source: "/downloads/:file*.apk",
        headers: [
          { key: "Content-Type", value: "application/vnd.android.package-archive" },
          { key: "Content-Disposition", value: 'attachment; filename="gobert.apk"' },
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default withBundleAnalyzer(withNextIntl(nextConfig));
