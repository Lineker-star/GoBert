// Phase gate: "no 404 on any link found by a crawl of the site in the lab".
// Breadth-first from /fr and /en, following same-origin <a href> links found in the rendered page
// (so links drawn by client components count too). Every unique path is visited once. Pages that
// need an account may redirect to sign-in: that is fine. Any 404 or 5xx fails the test, with the
// page that linked to it.
import { expect, test, type Page } from "@playwright/test";

const START = ["/fr", "/en"];
const MAX_PAGES = 150;
/** A path with a file extension is a download or an asset: check its status, do not render it. */
const FILE = /\/[^/]+\.[a-z0-9]{2,5}$/i;

type Broken = { path: string; status: number; from: string };

function skip(href: string, origin: string): string | null {
  if (!href || href.startsWith("#")) return null;
  if (/^(mailto|tel|sms|javascript|data|blob):/i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null; // external, wa.me, maps…
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/")) return null;
  return url.pathname.replace(/\/+$/, "") || "/";
}

async function linksOn(page: Page): Promise<string[]> {
  return page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href") ?? ""));
}

test("crawl: no link on the site leads to a 404 or a server error", async ({ page, request, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1280", "One crawl is enough (desktop shows the sidebar links too).");
  test.setTimeout(12 * 60_000);
  const origin = new URL(baseURL ?? "http://localhost:3000").origin;
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());

  const queue: { path: string; from: string }[] = START.map((path) => ({ path, from: "(start)" }));
  const seen = new Set<string>(START);
  const visited: { path: string; status: number }[] = [];
  const broken: Broken[] = [];

  while (queue.length && visited.length < MAX_PAGES) {
    const { path, from } = queue.shift()!;
    if (FILE.test(path)) {
      const res = await request.get(path, { maxRedirects: 5 });
      visited.push({ path, status: res.status() });
      if (res.status() === 404 || res.status() >= 500) broken.push({ path, status: res.status(), from });
      continue;
    }
    let status = 0;
    try {
      const res = await page.goto(path, { waitUntil: "load", timeout: 30_000 });
      status = res?.status() ?? 0;
    } catch (e) {
      // A navigation aborted by a client redirect is not a broken link; anything else is reported.
      if (!/ERR_ABORTED|interrupted by another navigation/i.test(String(e))) broken.push({ path, status: -1, from });
      continue;
    }
    visited.push({ path, status });
    if (status === 404 || status >= 500) {
      broken.push({ path, status, from });
      continue;
    }
    // Let client components draw their links (lists, cards) before reading them.
    await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
    for (const href of await linksOn(page)) {
      const next = skip(href, origin);
      if (next && !seen.has(next)) {
        seen.add(next);
        queue.push({ path: next, from: path });
      }
    }
  }

  const report = [
    `visited ${visited.length} page(s), ${queue.length} more found but not visited (cap ${MAX_PAGES})`,
    ...visited.map((v) => `  ${v.status} ${v.path}`),
    ...broken.map((b) => `BROKEN ${b.status} ${b.path} (linked from ${b.from})`),
  ].join("\n");
  console.log(report);
  await testInfo.attach("crawl-report.txt", { body: report, contentType: "text/plain" });

  expect(visited.length).toBeGreaterThan(5);
  expect(broken, report).toEqual([]);
});
