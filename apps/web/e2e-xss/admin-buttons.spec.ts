/**
 * Test Lab, Phase 8: every screen and button of the admin console, once per admin role.
 *
 * Each role signs in for real (password + authenticator code, scripts/lab/admin-session.mjs) and:
 *  - opens every page its role allows, and sees the "not open to your role" notice on the others
 *    (the menu must not list them either);
 *  - clicks every enabled button in the page body. A button passes when something happens: the page
 *    changes, a request leaves, a dialog or a download opens, or the address changes. A button
 *    that does nothing is a dead button and fails the test;
 *  - never gets a 403 from the database for a button the console showed (shown = allowed), never a
 *    5xx, never an uncaught error in the page.
 * Browser dialogs (confirm, prompt) are dismissed, so confirmations and reasons stop the action:
 * the dialog itself is the effect. When the console asks for a fresh authenticator code, the test
 * types one (the .totp file next to the session), so the re-authentication path runs too.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";

const ADMIN = process.env.ADMIN_URL ?? "http://localhost:3001/lab-admin-console";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(ADMIN)) throw new Error(`Refusing non-local URL: ${ADMIN}`);
const DIR = process.env.ADMIN_SESSIONS_DIR ?? "";
const PROVIDER = process.env.XSS_PROVIDER_ID ?? "";

const ALL = ["/overview", "/providers", "/providers/new", "/users", "/activity", "/reviews", "/flags", "/approvals",
  "/finance", "/pricing", "/cities", "/ai", "/system", "/incidents", "/audit", "/admins", "/account"];
const OPEN: Record<string, string[]> = {
  super_admin: ALL,
  support: ["/overview", "/incidents", "/providers", "/users", "/activity", "/reviews", "/flags", "/approvals", "/account"],
  verifier: ["/overview", "/providers", "/providers/new", "/users", "/activity", "/flags", "/approvals", "/account"],
  finance: ["/overview", "/activity", "/finance", "/approvals", "/account"],
};
const NOT_OPEN = /pas ouverte à votre rôle/;

function totp(secretBase32: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secretBase32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const h = crypto.createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

type Watch = { requests: number; dialogs: number; downloads: number; problems: string[] };

function watch(page: Page): Watch {
  const w: Watch = { requests: 0, dialogs: 0, downloads: 0, problems: [] };
  page.on("request", () => void w.requests++);
  page.on("download", () => void w.downloads++);
  page.on("dialog", (d) => {
    w.dialogs++;
    void d.dismiss().catch(() => undefined);
  });
  page.on("pageerror", (e) => w.problems.push(`page error: ${e.message.slice(0, 200)}`));
  page.on("response", async (r) => {
    if (!r.url().includes("/rest/v1/") && !r.url().includes("/functions/v1/")) return;
    if (r.status() >= 500) w.problems.push(`${r.status()} from ${new URL(r.url()).pathname}`);
    if (r.status() === 403) {
      const body = await r.text().catch(() => "");
      // reauth_required is the normal "type a new code" answer; anything else means the console
      // offered an action the database refuses for this role.
      if (!/reauth_required/.test(body)) w.problems.push(`403 from ${new URL(r.url()).pathname}: ${body.slice(0, 160)}`);
    }
  });
  return w;
}

async function mutations(page: Page) {
  return page.evaluate(() => (window as unknown as { __mut?: number }).__mut ?? 0);
}

/** Answer the console's "confirm with a code" dialog if it is open. */
async function answerReauth(page: Page, secret: string) {
  const dlg = page.getByRole("dialog", { name: "Confirmer avec un code" });
  if (!(await dlg.isVisible().catch(() => false))) return false;
  await dlg.locator("input").fill(totp(secret));
  await dlg.locator("button[type=submit]").click();
  await expect(dlg).toBeHidden({ timeout: 15_000 });
  return true;
}

async function closeOverlays(page: Page) {
  for (let i = 0; i < 3; i++) {
    const modal = page.locator('[role=dialog], [aria-modal="true"]').first();
    if (!(await modal.isVisible().catch(() => false))) return;
    await page.keyboard.press("Escape");
    const close = modal.getByRole("button", { name: /fermer|annuler|close/i }).first();
    if (await close.isVisible().catch(() => false)) await close.click({ timeout: 2000 }).catch(() => undefined);
  }
}

async function sweep(page: Page, url: string, w: Watch, secret: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const dead: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < 60; i++) {
    const buttons = page.locator("main button:visible:not([disabled])");
    const count = await buttons.count();
    // The next button not clicked yet, named by its text (or label) and its position. A button that
    // shows the current choice (pressed pill, selected tab) is left until another click unselects it.
    let target = -1;
    let name = "";
    for (let j = 0; j < count; j++) {
      const b = buttons.nth(j);
      const current = await b.evaluate((e) => e.getAttribute("aria-pressed") === "true" || e.getAttribute("aria-selected") === "true" || e.hasAttribute("aria-current")).catch(() => false);
      if (current) continue;
      const label = ((await b.getAttribute("aria-label")) ?? (await b.innerText().catch(() => "")) ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
      const key = `${j}:${label}`;
      if (!seen.has(key)) {
        seen.add(key);
        target = j;
        name = label || `button #${j}`;
        break;
      }
    }
    if (target < 0) break;
    // A submit button on a form with an empty required field makes the browser show its own message.
    const invalidForm = await buttons.nth(target).evaluate((e) => {
      const b = e as HTMLButtonElement;
      return b.type === "submit" && !!b.form && !b.form.checkValidity();
    }).catch(() => false);
    const before = { url: page.url(), mut: await mutations(page), req: w.requests, dlg: w.dialogs, dl: w.downloads };
    await buttons.nth(target).click({ timeout: 5000 }).catch((e) => dead.push(`${name} (could not click: ${String(e).slice(0, 80)})`));
    await page.waitForTimeout(1200);
    await answerReauth(page, secret).catch((e) => w.problems.push(`re-auth dialog on ${url}: ${String(e).slice(0, 120)}`));
    const moved = page.url() !== before.url;
    const effect = invalidForm || moved || (await mutations(page).catch(() => before.mut + 1)) > before.mut || w.requests > before.req || w.dialogs > before.dlg || w.downloads > before.dl;
    if (!effect) dead.push(name);
    if (moved) {
      await page.goto(url);
      await page.waitForLoadState("networkidle").catch(() => undefined);
    } else await closeOverlays(page);
  }
  return dead;
}

// Super admin last: its sweep blocks and changes accounts, the other roles' included.
for (const role of ["support", "verifier", "finance", "super_admin"]) {
  test.describe(`admin console as ${role}`, () => {
    const file = path.join(DIR, `admin-${role}.json`);
    test.skip(!DIR || !fs.existsSync(file), "no session for this role (run scripts/lab/admin-session.mjs)");
    const session = DIR && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const secret = DIR && fs.existsSync(`${file}.totp`) ? fs.readFileSync(`${file}.totp`, "utf8").trim() : "";

    test.beforeEach(async ({ context }) => {
      await context.addInitScript((s) => {
        if (location.port === "3001") sessionStorage.setItem("gobert-admin-auth", s);
        // No polling: a refresh every few seconds would look like an effect of any click.
        window.setInterval = (() => 0) as unknown as typeof window.setInterval;
        // Counts page changes, so a click that changes nothing can be told apart.
        (window as unknown as { __mut: number }).__mut = 0;
        new MutationObserver((m) => {
          (window as unknown as { __mut: number }).__mut += m.length;
        }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      }, session);
    });

    test("pages outside the role stay closed, and the menu does not list them", async ({ page }) => {
      const w = watch(page);
      await page.goto(`${ADMIN}/overview`);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await expect(page).not.toHaveURL(/\/login/);
      for (const p of ALL.filter((x) => !OPEN[role].includes(x))) {
        await expect(page.locator(`nav a[href$="${p}"]`), `menu lists ${p}`).toHaveCount(0);
        await page.goto(`${ADMIN}${p}`);
        await expect(page.locator("main"), `${p} for ${role}`).toContainText(NOT_OPEN, { timeout: 15_000 });
      }
      expect(w.problems).toEqual([]);
    });

    const pages = [...OPEN[role], ...(PROVIDER && OPEN[role].includes("/providers") ? [`/providers/${PROVIDER}`] : [])];
    for (const p of pages) {
      test(`every button on ${p} does something`, async ({ page }) => {
        test.setTimeout(240_000);
        const w = watch(page);
        const dead = await sweep(page, `${ADMIN}${p}`, w, secret);
        await expect(page.locator("main")).not.toContainText(NOT_OPEN);
        expect(dead, `dead buttons on ${p} for ${role}`).toEqual([]);
        expect(w.problems, `errors on ${p} for ${role}`).toEqual([]);
      });
    }
  });
}
