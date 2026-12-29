import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { NOINDEX, NOT_FOUND_ROUTE, rootRoutes } from "@/lib/root-routes.mjs";
import robots from "@/app/robots";
import { GET as notFound } from "@/app/x-not-found/route";

const BASE = "/lab-fake-base-path-123"; // a made-up value, never the real one
const ORIGIN = "https://admin.example.test";

/** Same matching rules as Next.js for these simple sources. */
function matches(source: string, path: string): boolean {
  if (!source.includes(":path")) return source === path;
  const pattern = source.replace(/^\/:path\((.*)\)$/, "$1");
  return new RegExp(`^/${pattern}$`).test(path);
}

describe("admin domain outside the secret base path (L1)", () => {
  it("app/robots.ts disallows everything and names no sitemap or path", () => {
    const r = robots();
    expect(r.rules).toEqual([{ userAgent: "*", disallow: "/" }]);
    expect(r.sitemap).toBeUndefined();
  });

  it("without a base path nothing extra is needed", () => {
    expect(rootRoutes({ basePath: "", env: {} })).toEqual({ rewrites: [], headers: [] });
  });

  it("outside the base path every URL is noindex, even without a known origin", () => {
    const { headers, rewrites } = rootRoutes({ basePath: BASE, env: {} });
    expect(headers).toEqual([{ source: "/:path*", basePath: false, headers: [{ key: "X-Robots-Tag", value: NOINDEX }] }]);
    expect(rewrites).toEqual([]);
  });

  it("robots.txt and every other root URL are fetched server-side; base-path URLs are untouched", () => {
    const { rewrites } = rootRoutes({ basePath: BASE, env: { VERCEL_PROJECT_PRODUCTION_URL: "admin.example.test" } });
    expect(rewrites.every((r) => r.basePath === false)).toBe(true);
    const target = (path: string) => rewrites.find((r) => matches(r.source, path))?.destination ?? null;
    expect(target("/robots.txt")).toBe(`${ORIGIN}${BASE}/robots.txt`);
    for (const p of ["/", "/login", "/admin", "/a/b.txt", "/lab-fake-base-path-1234", "/_next/static/x.js"]) {
      expect(target(p)).toBe(`${ORIGIN}${BASE}${NOT_FOUND_ROUTE}`);
    }
    for (const p of [BASE, `${BASE}/`, `${BASE}/login`]) expect(target(p)).toBeNull();
  });

  it("ADMIN_ROBOTS_ORIGIN wins; a malformed origin disables the rewrites", () => {
    const local = rootRoutes({ basePath: BASE, env: { ADMIN_ROBOTS_ORIGIN: "http://localhost:3101/", VERCEL_PROJECT_PRODUCTION_URL: "x.test" } });
    expect(local.rewrites[0].destination).toBe(`http://localhost:3101${BASE}/robots.txt`);
    expect(rootRoutes({ basePath: BASE, env: { ADMIN_ROBOTS_ORIGIN: "javascript:alert(1)" } }).rewrites).toEqual([]);
    expect(rootRoutes({ basePath: BASE, env: { ADMIN_ROBOTS_ORIGIN: "https://a.test/path" } }).rewrites).toEqual([]);
  });

  it("the plain 404 has no HTML that could reveal the base path", async () => {
    const res = notFound();
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(res.headers.get("x-robots-tag")).toBe(NOINDEX);
    expect(await res.text()).toBe("Not found\n");
  });

  it("the IP allow-list never blocks robots.txt, and still blocks the rest", async () => {
    process.env.ADMIN_ALLOWED_IPS = "10.0.0.1";
    const { middleware } = await import("@/middleware");
    const from = (path: string) => new NextRequest(`${ORIGIN}${path}`, { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(middleware(from("/robots.txt")).status).toBe(200);
    expect(middleware(from("/login")).status).toBe(404);
    delete process.env.ADMIN_ALLOWED_IPS;
  });
});
