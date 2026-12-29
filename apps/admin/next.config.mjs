import { fileURLToPath } from "url";
import { rootRoutes } from "./lib/root-routes.mjs";

/**
 * The admin console is only reachable under a secret path, e.g.
 *   ADMIN_BASE_PATH=/ops-7f3k9q2m8x  →  https://admin.example.cm/ops-7f3k9q2m8x/login
 * Every other URL returns 404. Production builds refuse to start without it.
 */
const basePath = process.env.ADMIN_BASE_PATH || "";
const isProd = process.env.NODE_ENV === "production";

if (basePath && !/^\/[A-Za-z0-9_-]{12,}$/.test(basePath)) {
  throw new Error("ADMIN_BASE_PATH must look like /some-secret-slug (letters, digits, - or _, at least 12 characters).");
}
if (isProd && !basePath && process.env.NEXT_PUBLIC_USE_MOCKS !== "true") {
  throw new Error("Set ADMIN_BASE_PATH (secret URL path) before building the admin console for production.");
}

// robots.txt, noindex and a plain 404 at the domain root, outside the secret path (see lib/root-routes.mjs).
const outsideBase = rootRoutes({ basePath, env: process.env });

const supabaseHost = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").host;
  } catch {
    return "";
  }
})();

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com${isProd ? "" : " 'unsafe-eval'"}`,
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob:${supabaseHost ? ` https://${supabaseHost}` : ""}`,
  "font-src 'self' data:",
  `connect-src 'self' https://challenges.cloudflare.com${supabaseHost ? ` https://${supabaseHost} wss://${supabaseHost}` : ""}${isProd ? "" : " http://localhost:* ws:"}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // No Next.js "N" badge in the corner while developing.
  devIndicators: false,
  // This app has its own lockfile; don't let Next guess the monorepo root.
  outputFileTracingRoot: fileURLToPath(new URL(".", import.meta.url)),
  basePath: basePath || undefined,
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  // Lets a second instance (e.g. CI or a preview build) run without clobbering the dev server's .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async rewrites() {
    return { beforeFiles: outsideBase.rewrites, afterFiles: [], fallback: [] };
  },
  async headers() {
    return [
      ...outsideBase.headers,
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        ],
      },
    ];
  },
};

export default nextConfig;
