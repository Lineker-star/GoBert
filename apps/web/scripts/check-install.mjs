// Checks the "install the app" button on Android, iPhone and desktop.
//   SHOT_BASE=https://gobert.online OUT=/some/folder node scripts/check-install.mjs
import { chromium, devices } from "@playwright/test";
import { createHash } from "crypto";
import { mkdirSync, readFileSync } from "fs";

const BASE = process.env.SHOT_BASE || "http://localhost:3300";
const OUT = process.env.OUT;
if (OUT) mkdirSync(OUT, { recursive: true });
const release = readFileSync(new URL("../lib/app-release.ts", import.meta.url), "utf8");
const expected = release.match(/sha256: "([0-9a-f]+)"/)[1];
let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const shot = (page, name) => (OUT ? page.waitForTimeout(700).then(() => page.screenshot({ path: `${OUT}/${name}.png` })) : undefined);

/** The dialog must cover the screen and its panel must sit fully inside it. */
async function dialogFits(page) {
  return page.evaluate(async () => {
    const d = document.querySelector('[role="dialog"]');
    if (!d) return "no dialog";
    // Measure the resting position, not the slide-up animation.
    await Promise.all(d.getAnimations({ subtree: true }).filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => undefined)));
    const o = d.getBoundingClientRect();
    const p = d.firstElementChild.getBoundingClientRect();
    const full = o.width >= innerWidth - 1 && o.height >= innerHeight - 1;
    const inside = p.top >= -1 && p.bottom <= innerHeight + 1 && p.left >= -1 && p.right <= innerWidth + 1;
    return full && inside ? "ok" : `overlay ${Math.round(o.width)}x${Math.round(o.height)}, panel ${Math.round(p.top)}-${Math.round(p.bottom)} of ${innerHeight}`;
  });
}

const browser = await chromium.launch();

// The file itself, as any phone would fetch it
{
  const ctx = await browser.newContext();
  const res = await ctx.request.get(`${BASE}/downloads/gobert.apk?v=1`);
  const h = res.headers();
  check("APK is served", res.status() === 200, String(res.status()));
  check("APK has the Android file type", h["content-type"] === "application/vnd.android.package-archive", h["content-type"]);
  check("APK downloads instead of opening", /attachment/.test(h["content-disposition"] ?? ""), h["content-disposition"]);
  check("APK content is the published release", createHash("sha256").update(await res.body()).digest("hex") === expected);
  const links = await ctx.request.get(`${BASE}/.well-known/assetlinks.json`, { maxRedirects: 0 });
  check("assetlinks.json is served without a redirect, as JSON", links.status() === 200 && /json/.test(links.headers()["content-type"] ?? ""), `${links.status()} ${links.headers()["content-type"]}`);
  await ctx.close();
}

for (const locale of ["fr", "en"]) {
  const ctx = await browser.newContext({ ...devices["Pixel 7"], acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/${locale}`, { waitUntil: "load" });
  const btn = page.getByRole("link", { name: locale === "fr" ? "Télécharger l'app" : "Download app" }).first();
  const visible = await btn.waitFor({ timeout: 20000 }).then(() => true, () => false);
  check(`Android ${locale}: button visible on the home page`, visible);
  if (!visible) continue;
  if (locale === "fr") await shot(page, "android-home");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }).catch(() => null), btn.tap()]);
  check(`Android ${locale}: one tap downloads the file`, !!dl && dl.suggestedFilename() === "gobert.apk", dl?.suggestedFilename());
  if (dl) check(`Android ${locale}: downloaded file is intact`, createHash("sha256").update(readFileSync(await dl.path())).digest("hex") === expected);
  const fits = await dialogFits(page);
  check(`Android ${locale}: instructions fit the screen`, fits === "ok", fits);
  check(`Android ${locale}: no untranslated text`, !/install\.[a-zA-Z]/.test(await page.locator('[role="dialog"]').innerText()));
  check(`Android ${locale}: page still open after the tap`, new URL(page.url()).pathname === `/${locale}`, page.url());
  if (locale === "fr") await shot(page, "android-steps");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(`Android ${locale}: no sideways scrolling`, overflow <= 1, `${overflow}px`);
  await ctx.close();
}

// The dashboard banner has an animated parent, which used to trap the dialog
{
  const ctx = await browser.newContext({ ...devices["Pixel 7"], acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/fr/dashboard`, { waitUntil: "load" });
  const links = page.getByRole("link", { name: "Télécharger l'app" });
  await links.first().waitFor({ timeout: 20000 });
  const banner = links.last();
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }).catch(() => null), banner.tap()]);
  check("Android dashboard banner: downloads", !!dl, `${await links.count()} buttons`);
  const fits = await dialogFits(page);
  check("Android dashboard banner: instructions fit the screen", fits === "ok", fits);
  await ctx.close();
}

// iPhone: no APK, "Add to Home Screen" steps
{
  const { defaultBrowserType: _ignored, ...iphone } = devices["iPhone 14"];
  const ctx = await browser.newContext(iphone);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/fr`, { waitUntil: "load" });
  const btn = page.getByRole("button", { name: "Installer l'app" }).first();
  const visible = await btn.waitFor({ timeout: 20000 }).then(() => true, () => false);
  check("iPhone: button visible on the home page", visible);
  if (visible) {
    await btn.tap();
    const fits = await dialogFits(page);
    check("iPhone: steps fit the screen", fits === "ok", fits);
    check("iPhone: no APK is offered", (await page.locator('a[href*=".apk"]').count()) === 0);
    await shot(page, "iphone-steps");
  }
  await ctx.close();
}

// Computer without a native prompt: steps + Android download
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/fr`, { waitUntil: "load" });
  const btn = page.getByRole("button", { name: "Installer l'app" }).first();
  await btn.waitFor({ timeout: 20000 });
  await btn.click();
  const link = page.getByRole("link", { name: /APK Android/ });
  if (await link.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    const fits = await dialogFits(page);
    check("Computer: steps fit the screen", fits === "ok", fits);
    await shot(page, "desktop-steps");
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }).catch(() => null), link.click()]);
    check("Computer: Android APK downloads", !!dl && dl.suggestedFilename() === "gobert.apk");
  } else check("Computer: native install prompt or steps shown", false, "neither appeared");
  await ctx.close();
}

// Inside the installed app the button must disappear
{
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  await ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q.includes("display-mode: standalone") ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(q));
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/fr`, { waitUntil: "load" });
  await page.waitForTimeout(4000);
  check("Inside the installed app: button hidden", (await page.locator('a[href*=".apk"]').count()) === 0);
  await ctx.close();
}

await browser.close();
console.log(failed ? `\n${failed} FAILED` : "\nall install checks passed");
process.exit(failed ? 1 : 0);
