// Test Lab: public site pages (Phase 2 — L5 legal pages, robots/sitemap, L6 branded 404,
// L12 vehicle links, L13 support address). Production build, every outside request blocked.
import { expect, test, type Page } from "@playwright/test";

const SUPPORT = "support@gobert.online";

const LEGAL = {
  fr: { privacy: "Politique de confidentialité", terms: "Conditions d'utilisation", notFound: "Page introuvable", home: "Accueil" },
  en: { privacy: "Privacy policy", terms: "Terms of use", notFound: "Page not found", home: "Home" },
} as const;

async function localOnly(page: Page, errors: string[]) {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  page.on("pageerror", (e) => errors.push(e.message));
}

for (const locale of ["fr", "en"] as const) {
  const t = LEGAL[locale];

  for (const kind of ["privacy", "terms"] as const) {
    test(`${locale}: ${kind} page loads with the lawyer-review draft banner`, async ({ page }) => {
      const errors: string[] = [];
      await localOnly(page, errors);
      const res = await page.goto(`/${locale}/${kind}`);
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { name: t[kind], level: 2 })).toBeVisible();
      await expect(page).toHaveTitle(new RegExp(`^${t[kind]} \\| GoBert$`));
      // The draft warning is shown in both languages, whatever the page language.
      // .first(): while the streamed page swaps in, the banner can briefly exist twice.
      const banner = page.getByTestId("legal-draft-banner").first();
      await expect(banner).toBeVisible();
      await expect(banner).toContainText("avocat au Cameroun");
      await expect(banner).toContainText("lawyer in Cameroon");
      // Real support mailbox only.
      await expect(page.locator(`a[href="mailto:${SUPPORT}"]`).first()).toBeVisible();
      expect(await page.content()).not.toContain("gobert.cm");
      // Each document links to the other one.
      const other = kind === "privacy" ? "terms" : "privacy";
      await expect(page.locator(`main a[href="/${locale}/${other}"]`).first()).toBeVisible();
      expect(errors).toEqual([]);
    });
  }

  test(`${locale}: unknown URL returns 404 with the branded page`, async ({ page }) => {
    const errors: string[] = [];
    await localOnly(page, errors);
    const res = await page.goto(`/${locale}/this-page-does-not-exist-42`);
    expect(res?.status()).toBe(404);
    const card = page.getByTestId("not-found").first();
    await expect(card.getByRole("heading", { name: t.notFound })).toBeVisible();
    await expect(card.locator(`a[href="/${locale}"]`)).toBeVisible();
    await expect(card.locator(`a[href="/${locale}/directory"]`)).toBeVisible();
    await expect(card.locator(`a[href="/${locale}/assistant"]`)).toBeVisible();
    await expect(card.locator(`a[href="mailto:${SUPPORT}"]`)).toBeVisible();
    await expect(page).toHaveTitle(new RegExp(t.notFound));
    expect(errors).toEqual([]);
  });

  test(`${locale}: partners page footer links to privacy, terms and support`, async ({ page }) => {
    const errors: string[] = [];
    await localOnly(page, errors);
    await page.goto(`/${locale}/partners`);
    const footer = page.locator("footer").last();
    await expect(footer.locator(`a[href="/${locale}/privacy"]`)).toBeVisible();
    await expect(footer.locator(`a[href="/${locale}/terms"]`)).toBeVisible();
    await expect(footer.locator(`a[href="mailto:${SUPPORT}"]`)).toBeVisible();
    // L12: service tiles use one canonical parameter and never the old /map?service= form.
    expect(await page.locator('a[href*="/map?service="]').count()).toBe(0);
    await expect(page.locator(`a[href="/${locale}?vehicle=moto"]`).first()).toBeAttached();
    expect(errors).toEqual([]);
  });
}

test("unknown URL outside a locale returns 404 with the bilingual branded page", async ({ page }) => {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  const res = await page.goto("/missing-file-42.txt");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: LEGAL.fr.notFound })).toBeVisible();
  await expect(page.getByRole("heading", { name: LEGAL.en.notFound })).toBeVisible();
  await expect(page.locator(`a[href="mailto:${SUPPORT}"]`).first()).toBeVisible();
});

test("robots.txt allows public pages, closes the API and account pages, and names the sitemap", async ({ request }) => {
  const res = await request.get("/robots.txt");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/plain");
  const body = await res.text();
  expect(body).toMatch(/User-Agent: \*/i);
  expect(body).toContain("Allow: /");
  expect(body).toContain("Disallow: /api/");
  expect(body).toContain("Disallow: /fr/dashboard");
  expect(body).toContain("Disallow: /en/profile");
  expect(body).not.toMatch(/Disallow: \/(fr|en)\/(privacy|terms|directory)\b/);
  expect(body).toMatch(/Sitemap: https?:\/\/[^\s]+\/sitemap\.xml/);
});

test("sitemap.xml lists the public pages in both languages with alternates", async ({ request }) => {
  const res = await request.get("/sitemap.xml");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("xml");
  const body = await res.text();
  for (const path of ["/fr", "/en", "/fr/privacy", "/en/privacy", "/fr/terms", "/en/terms", "/fr/directory", "/en/partners"]) {
    expect(body).toContain(`${path}</loc>`);
  }
  expect(body).toContain('hreflang="en"');
  expect(body).not.toContain("/dashboard");
  expect(body).not.toContain("/api/");
});

test("old /map?service= links land on the planner with the canonical ?vehicle=", async ({ page }) => {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  await page.goto("/fr/map?service=ride");
  await expect(page).toHaveURL(/\/fr\?vehicle=taxi$/);
  await page.goto("/en/map?vehicle=moto&service=moto");
  await expect(page).toHaveURL(/\/en\?vehicle=moto$/);
});
