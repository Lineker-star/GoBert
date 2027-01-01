import createNextIntlPlugin from "next-intl/plugin";
import bundleAnalyzer from "@next/bundle-analyzer";
import { fileURLToPath } from "url";

const withNextIntl = createNextIntlPlugin("./i18n.ts");
const withBundleAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === "true" });

// The Content-Security-Policy is set per request in middleware.ts (lib/csp.ts), with a nonce.
const securityHeaders = [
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
    // Production builds optimise only the app's own images: no outside host can be fetched or billed
    // through /_next/image. Map tiles load straight from the tile server; avatars exist only in mocks.
    remotePatterns: process.env.NEXT_PUBLIC_USE_MOCKS === "true" ? [{ protocol: "https", hostname: "i.pravatar.cc" }] : [],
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
