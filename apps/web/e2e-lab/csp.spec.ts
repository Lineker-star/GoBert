// Test Lab: the Content-Security-Policy (Phase 3). The lab runs with the default mode (enforced, no
// CSP_MODE set), so these tests also prove the default enforces, and a script, style, image or
// connection the policy forgot would be blocked here first.
import { expect, test, type Page } from "@playwright/test";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

async function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Outside requests stay blocked, except map tiles, answered locally so the map really draws.
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  await page.route(/^https:\/\/tile\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.effectiveDirective} ${e.blockedURI}`),
    );
  });
  return errors;
}
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

test("pages get an enforced policy with a fresh nonce, and every script carries it", async ({ request }) => {
  const a = await request.get("/fr");
  const b = await request.get("/fr");
  const csp = a.headers()["content-security-policy"];
  expect(csp, "enforced (not report-only) in the lab").toBeTruthy();
  for (const d of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "'strict-dynamic'", "report-uri /api/csp-report"]) expect(csp).toContain(d);
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  const nonceA = /'nonce-([^']+)'/.exec(csp)?.[1];
  const nonceB = /'nonce-([^']+)'/.exec(b.headers()["content-security-policy"])?.[1];
  expect(nonceA && nonceA.length >= 16).toBeTruthy();
  expect(nonceA).not.toEqual(nonceB);

  const html = await a.text();
  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) if (!/type="application\/(ld\+)?json"/.test(tag)) expect(tag, tag.slice(0, 80)).toContain(`nonce="${nonceA}"`);

  for (const h of ["x-content-type-options", "referrer-policy", "permissions-policy", "strict-transport-security"]) expect(a.headers()[h], h).toBeTruthy();
  expect(a.headers()["permissions-policy"]).toContain("geolocation=(self)");
});

for (const path of ["/fr", "/en", "/fr/directory", "/fr/assistant", "/fr/auth", "/fr/privacy"]) {
  test(`no policy violation on ${path}`, async ({ page }) => {
    const errors = await watch(page);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1_500);
    expect(await violations(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("booking flow works under the policy (map, quotes, places)", async ({ page }) => {
  const errors = await watch(page);
  await page.goto("/fr");
  await page.getByRole("button", { name: "Hôpital Régional" }).first().click();
  await expect(page.getByRole("button", { name: /FCFA/ }).first()).toBeVisible({ timeout: 20_000 });
  expect(await violations(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test("the report endpoint accepts a report and answers 204, and junk too", async ({ request }) => {
  const ok = await request.post("/api/csp-report", {
    headers: { "content-type": "application/csp-report" },
    data: JSON.stringify({ "csp-report": { "document-uri": "http://localhost:3000/fr?x=1", "effective-directive": "script-src-elem", "blocked-uri": "https://evil.example/x.js" } }),
  });
  expect(ok.status()).toBe(204);
  const junk = await request.post("/api/csp-report", { data: "x".repeat(50_000) });
  expect(junk.status()).toBe(204);
});
