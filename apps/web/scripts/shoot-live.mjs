// Live smoke test against the real Supabase project (no passwords involved).
//   READ_ONLY=1 skips creating (and cancelling) a real guest trip.
//   SHOT_BASE=http://localhost:3100 ADMIN_BASE=http://localhost:3101 ADMIN_PATH=/ops-… node scripts/shoot-live.mjs
import { chromium } from "@playwright/test";
import { mkdirSync } from "fs";
import { fileURLToPath } from "url";

const OUT = fileURLToPath(new URL("../../../docs/screens/r12-live", import.meta.url));
mkdirSync(OUT, { recursive: true });
const BASE = process.env.SHOT_BASE || "http://localhost:3000";
const ADMIN = process.env.ADMIN_BASE || "http://localhost:3001";
const ADMIN_PATH = process.env.ADMIN_PATH || "";
const errors = [];
const results = [];
const check = (name, ok, extra = "") => results.push(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
const shot = async (page, name) => {
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const watch = (page, label) => {
  page.on("pageerror", (e) => errors.push(`[${label}] ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/data:,|font-size:0;color:transparent|openstreetmap|osrm|photon|nominatim|Failed to load resource|pravatar|status of 4\d\d/i.test(m.text())) errors.push(`[${label}] ${m.text().slice(0, 200)}`);
  });
};

const browser = await chromium.launch();

// Demo API must be gone in live mode
{
  const page = await browser.newPage();
  const res = await page.request.get(`${BASE}/api/mock/admin/queue`);
  check("demo API disabled (/api/mock → 404)", res.status() === 404, String(res.status()));
  await page.close();
}

// Guest books a real trip through the UI
{
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    geolocation: { latitude: 4.5776, longitude: 13.6852, accuracy: 12 },
    permissions: ["geolocation"],
  });
  const page = await ctx.newPage();
  watch(page, "guest");
  const rpc = (fn, body = {}) =>
    page.evaluate(
      async ([url, key, name, args]) => (await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify(args) })).json(),
      [process.env.SUPABASE_URL, process.env.SUPABASE_KEY, fn, body],
    );
  let apiOnline = null;
  page.on("response", async (res) => {
    // The home screen counts the riders around the customer with the selected vehicle (moto).
    if (res.url().includes("/rpc/nearby_riders")) apiOnline = (await res.json().catch(() => [])).filter((r) => r.vehicle === "moto").length;
  });
  await page.goto(`${BASE}/fr`, { waitUntil: "networkidle" });
  await page.waitForTimeout(5000);
  const online = (await page.locator("text=/rider(s)? en ligne/").first().textContent().catch(() => "")) ?? "";
  // The number must be the real one, including zero (never demo profiles).
  const shown = /Aucun/.test(online) ? 0 : Number(online.match(/\d+/)?.[0] ?? NaN);
  check("home shows the real number of online riders", apiOnline !== null && shown === apiOnline, "page: " + online.trim() + " | database: " + apiOnline);
  check("GPS finds the town by itself", (await page.getByRole("button", { name: /^Ville : Bertoua/ }).count()) > 0 && (await page.getByText(/GPS précise à/).count()) > 0);
  const cities = await rpc("list_cities");
  const asked = ["Yaoundé", "Douala", "Ebolowa", "Sangmélima", "Nkongsamba", "Buea", "Kumba", "Limbé", "Tiko", "Bamenda", "Bafoussam", "Ngaoundéré", "Garoua", "Maroua", "Abong-Mbang"];
  check("all requested towns are live", Array.isArray(cities) && asked.every((n) => cities.some((c) => c.name === n)), `${cities?.length} towns`);
  await shot(page, "00-live-home");
  await page.getByLabel("Départ").fill("Marché");
  await page.getByRole("button", { name: /Marché Central/ }).first().click();
  await page.getByLabel("Arrivée").fill("Hôpital");
  await page.getByRole("button", { name: /Hôpital Régional/ }).first().click();
  const priceBtn = page.getByRole("button", { name: /^Réserver Moto · .*\d/ }).first();
  await priceBtn.waitFor({ timeout: 6000 }).catch(() => undefined);
  const price = await priceBtn.textContent().catch(() => "");
  check("fare from quote_trip()", /\d/.test(price ?? ""), (price ?? "").trim());
  await shot(page, "01-live-quote");
  if (process.env.READ_ONLY) {
    check("guest booking skipped (READ_ONLY)", true);
  } else {
  await page.getByRole("button", { name: /^Réserver Moto/ }).click();
  let booked = false;
  try {
    await page.waitForURL(/booking\?id=/, { timeout: 30000 });
    booked = true;
  } catch {
    // fall through
  }
  check("guest booking created without an account (anonymous auth + create_trip_quoted)", booked, page.url().replace(BASE, ""));
  await page.waitForTimeout(4000);
  await shot(page, "02-live-searching");
  const searching = await page.locator("text=Recherche d'un rider").count();
  check("trip status read back via get_trip()", searching > 0);
  // cancel so no real rider is disturbed
  const cancel = page.getByRole("button", { name: /Annuler la course/ });
  if (await cancel.count()) {
    await cancel.click();
    await page.waitForTimeout(4000);
    check("guest can cancel own trip (set_trip_status)", (await page.locator("text=Course annulée").count()) > 0);
    await shot(page, "03-live-cancelled");
  }
  }
  // Directory from the database; guests never get phone numbers
  await page.goto(`${BASE}/fr/directory`, { waitUntil: "networkidle" });
  await page.waitForTimeout(4000);
  const providerLinks = () => page.evaluate(() => new Set([...document.querySelectorAll('a[href*="/providers/"]')].map((a) => a.getAttribute("href"))).size);
  const inTown = (await rpc("search_providers", { p_city: "Bertoua", p_limit: 24 })).total;
  const townCards = await providerLinks();
  check("directory shows exactly the town's published providers", townCards === Math.min(inTown, 24), `page: ${townCards} | database: ${inTown}`);
  if (inTown === 0) {
    check("empty town says so", (await page.locator("text=Aucun prestataire vérifié à Bertoua pour le moment").count()) > 0);
    await page.getByRole("button", { name: "Voir toutes les villes" }).click();
    await page.waitForTimeout(3000);
  }
  const telLinks = await page.locator('a[href^="tel:"]').count();
  const expected = (await rpc("search_providers", { p_limit: 24, ...(inTown ? { p_city: "Bertoua" } : {}) })).total;
  const cards = await providerLinks();
  check("all-towns list matches the database", cards === Math.min(expected, 24), `page: ${cards} | database: ${expected}`);
  check("guests get no phone numbers", telLinks === 0, `${telLinks} tel: links`);
  await shot(page, "04-live-directory");
  if (cards > 0) {
    await page.locator('a[href*="/providers/"]').first().click();
    await page.waitForURL(/providers\//);
    await page.waitForTimeout(4000);
    check("provider offers locked for guests", (await page.locator("text=Connectez-vous pour voir les offres").count()) > 0);
    await shot(page, "05-live-provider-locked");
  }
  await ctx.close();
}

// SMS sign-in without an SMS provider configured: clear message, no crash
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  watch(page, "auth");
  await page.goto(`${BASE}/fr/auth?role=customer`, { waitUntil: "networkidle" });
  await page.locator("#phone").fill("690990009");
  await page.getByRole("button", { name: /Recevoir le code/ }).click();
  await page.waitForTimeout(5000);
  const alert = (await page.locator('[role="alert"]').first().textContent().catch(() => "")) ?? "";
  const challenged = (await page.locator('[data-captcha="turnstile"]').count()) > 0;
  check("SMS request is protected by the CAPTCHA (or answers clearly)", challenged || alert.trim().length > 0, challenged ? "Cloudflare challenge shown to this automated browser" : alert.trim());
  await shot(page, "06-live-sms-no-provider");
  await page.close();
}

// Admin console only under the secret path
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  watch(page, "admin");
  const plain = await page.request.get(`${ADMIN}/login`);
  check("admin console hidden without secret path", plain.status() === 404, String(plain.status()));
  const secret = await page.goto(`${ADMIN}${ADMIN_PATH}/login`, { waitUntil: "networkidle" });
  check("admin login reachable at secret path", secret?.status() === 200, String(secret?.status()));
  check("no demo-mode banner in live admin", (await page.locator("text=Mode démo").count()) === 0);
  await shot(page, "07-live-admin-login");
  await page.goto(`${ADMIN}${ADMIN_PATH}/overview`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  check("admin pages redirect to login without a 2FA session", page.url().endsWith("/login"), page.url().replace(ADMIN, ""));
  await page.close();
}

await browser.close();
console.log(results.join("\n"));
console.log(errors.length ? `\nPAGE ERRORS:\n${errors.join("\n")}` : "\nno page errors");
