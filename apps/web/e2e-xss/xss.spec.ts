/**
 * Test Lab, Phase 6 item 3: script injection. supabase/lab/xss_payloads.sql puts script payloads in
 * every free-text field (names, labels, notes, bios, reviews, application answers...). A real admin
 * session (password + authenticator code) then opens every page of the admin console, and a visitor
 * opens the public pages. No payload may become markup, a script, an event handler or a javascript:
 * link, and no dialog may open. The payload text must be visible as text where the data is listed,
 * so a page that shows nothing cannot pass by accident.
 */
import fs from "node:fs";
import { test, expect, type Page } from "@playwright/test";

const ADMIN = process.env.ADMIN_URL ?? "http://localhost:3001/lab-admin-console";
const WEB = process.env.BASE_URL ?? "http://localhost:3000";
for (const u of [ADMIN, WEB]) if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(u)) throw new Error(`Refusing non-local URL: ${u}`);
const SESSION = fs.readFileSync(process.env.ADMIN_SESSION_FILE ?? "", "utf8");
const RIDER = process.env.XSS_PROVIDER_ID ?? "";
const BUSINESS = process.env.XSS_BUSINESS_ID ?? "";

async function inspect(page: Page) {
  return page.evaluate(() => {
    const injected = [...document.querySelectorAll('img[src="x"], svg[onload], [onerror], [onload], [onmouseover], [onclick]')]
      .map((e) => e.outerHTML.slice(0, 160));
    const scripts = [...document.querySelectorAll("script:not([src])")]
      .filter((s) => /alert\(/.test(s.textContent ?? "") && !/__next_f|__NEXT_DATA__/.test(s.textContent ?? ""))
      .map((s) => s.outerHTML.slice(0, 160));
    const links = [...document.querySelectorAll("a[href]")]
      .filter((a) => /^\s*javascript:/i.test(a.getAttribute("href") ?? ""))
      .map((a) => a.outerHTML.slice(0, 160));
    return { injected, scripts, links, shown: document.body.innerText.includes("gobertxss") };
  });
}

async function visit(page: Page, url: string, mustShow: boolean, dialogs: string[]) {
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  if (mustShow) await expect.poll(async () => (await inspect(page)).shown, { timeout: 15_000, message: `payload text shown on ${url}` }).toBe(true);
  else await page.waitForTimeout(1500);
  // Hovering and clicking list rows is what an admin does: no handler may fire.
  for (const el of (await page.locator("tr, li, [role=row]").all()).slice(0, 8)) await el.hover({ timeout: 1000 }).catch(() => undefined);
  const r = await inspect(page);
  expect(r.injected, `markup injected on ${url}`).toEqual([]);
  expect(r.scripts, `script injected on ${url}`).toEqual([]);
  expect(r.links, `javascript: link on ${url}`).toEqual([]);
  expect(dialogs, `a dialog opened on ${url}`).toEqual([]);
  return r;
}

test.describe("admin console", () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript((s) => {
      if (location.port === "3001") sessionStorage.setItem("gobert-admin-auth", s);
    }, SESSION);
  });

  test("the lab admin is really signed in (aal2 + admin role)", async ({ page }) => {
    await page.goto(`${ADMIN}/overview`);
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.locator("body")).not.toContainText(/accès refusé|access denied/i);
  });

  const pages: [string, boolean][] = [
    ["/overview", false],
    ["/providers", true],
    [`/providers/${RIDER}`, true],
    [`/providers/${BUSINESS}`, true],
    ["/users", true],
    ["/reviews", true],
    ["/activity", false],
    ["/audit", false],
    ["/ai", false],
    ["/cities", false],
    ["/pricing", false],
  ];
  for (const [path, mustShow] of pages) {
    const title = path === `/providers/${RIDER}` ? "/providers/:rider" : path === `/providers/${BUSINESS}` ? "/providers/:business" : path;
    test(`no injection on ${title}`, async ({ page }) => {
      const dialogs: string[] = [];
      page.on("dialog", (d) => {
        dialogs.push(d.message());
        void d.dismiss();
      });
      await visit(page, `${ADMIN}${path}`, mustShow, dialogs);
      await expect(page).not.toHaveURL(/\/login/);
    });
  }
});

test.describe("public pages", () => {
  const pages: [string, boolean][] = [
    [`/fr/providers/${BUSINESS}`, true],
    ["/fr/rent", false],
    ["/en/rent", false],
    ["/fr", false],
  ];
  for (const [path, mustShow] of pages) {
    test(`no injection on ${path.replace(/[0-9a-f-]{36}/, ":id")}`, async ({ page }) => {
      const dialogs: string[] = [];
      page.on("dialog", (d) => {
        dialogs.push(d.message());
        void d.dismiss();
      });
      await visit(page, `${WEB}${path}`, mustShow, dialogs);
    });
  }
});
