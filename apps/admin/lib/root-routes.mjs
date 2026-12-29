// What the admin domain answers OUTSIDE its secret base path, without ever revealing that path.
//
// With `basePath`, Next.js serves everything — app/robots.ts, public files and even middleware
// (its matcher is prefixed with the base path) — only under that path. Left alone, every other URL
// gets Next's own 404 page, whose HTML loads scripts and styles from "<basePath>/_next/…": anyone
// opening https://<admin domain>/ could read the secret path in the page source.
//
// From next.config.mjs:
//   1. every URL outside the base path gets `X-Robots-Tag: noindex` (headers with basePath: false);
//   2. /robots.txt is fetched server-side from <origin><basePath>/robots.txt ("Disallow: /");
//   3. every other URL is fetched server-side from <origin><basePath>/x-not-found, a plain-text 404
//      with no script, style or link.
// Next.js only allows rewrites outside the base path to an absolute URL, so this needs the public
// origin: ADMIN_ROBOTS_ORIGIN, or Vercel's VERCEL_PROJECT_PRODUCTION_URL. The visitor only sees
// the response, never the destination.

export const NOINDEX = "noindex, nofollow, noarchive";
export const NOT_FOUND_ROUTE = "/x-not-found";

/**
 * @param {{ basePath: string, env: Record<string, string | undefined> }} options
 * @returns {{ rewrites: { source: string, destination: string, basePath: false }[], headers: { source: string, basePath: false, headers: { key: string, value: string }[] }[] }}
 */
export function rootRoutes({ basePath, env }) {
  if (!basePath) return { rewrites: [], headers: [] }; // the app itself is at the root
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "";
  const origin = (env.ADMIN_ROBOTS_ORIGIN || vercel).replace(/\/+$/, "");
  const headers = [{ source: "/:path*", basePath: false, headers: [{ key: "X-Robots-Tag", value: NOINDEX }] }];
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(origin)) return { rewrites: [], headers };
  const slug = basePath.slice(1); // letters, digits, - and _ only (checked in next.config.mjs)
  const notFound = `${origin}${basePath}${NOT_FOUND_ROUTE}`;
  const rewrites = [
    { source: "/robots.txt", destination: `${origin}${basePath}/robots.txt`, basePath: false },
    { source: "/", destination: notFound, basePath: false },
    { source: `/:path((?!${slug}(?:/|$)).+)`, destination: notFound, basePath: false },
  ];
  return { rewrites, headers };
}
