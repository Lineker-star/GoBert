// End-to-end test of the whole app in demo mode (NEXT_PUBLIC_USE_MOCKS=true). Nothing leaves the machine.
//   SHOT_BASE=http://localhost:3200 ADMIN_BASE=http://localhost:3201 node scripts/e2e-mock.mjs
// Checks: the sign-up flows of all three account types, the "signed in without a profile" redirect,
// guest booking, and a crawl of every page (HTTP status, JS errors, console errors, missing
// translations, horizontal overflow on phones) for guests, customers, riders, businesses and admins.
import { chromium } from "@playwright/test";
import { mkdirSync } from "fs";
import { fileURLToPath } from "url";

const OUT = fileURLToPath(new URL("../../../docs/screens/r13-e2e", import.meta.url));
mkdirSync(OUT, { recursive: true });
const BASE = process.env.SHOT_BASE || "http://localhost:3200";
const ADMIN = process.env.ADMIN_BASE || "http://localhost:3201";
const ADMIN_PATH = process.env.ADMIN_PATH || "";
const results = [];
const problems = [];
const check = (name, ok, extra = "") => {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  return ok;
};
const IGNORED = /openstreetmap|osrm|photon|nominatim|Failed to load resource|pravatar|status of 4\d\d|Download the React DevTools|\[HMR\]|\[Fast Refresh\]/i;

function watch(page, label) {
  page.on("pageerror", (e) => problems.push(`[${label}] JS error: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if ((m.type() === "error" || /MISSING_MESSAGE/.test(m.text())) && !IGNORED.test(m.text())) problems.push(`[${label}] console: ${m.text().slice(0, 300)}`);
  });
}

async function shot(page, name) {
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${name}.png` }).catch(() => undefined);
}

/** Visit a page and check it renders cleanly. */
async function visit(page, label, path, { mobile = false } = {}) {
  const res = await page.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 90000 }).catch((e) => {
    problems.push(`[${label}] ${path} navigation failed: ${e.message.slice(0, 160)}`);
    return null;
  });
  await page.waitForTimeout(1500);
  const status = res?.status() ?? 0;
  if (status >= 400) problems.push(`[${label}] ${path} → HTTP ${status}`);
  const info = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    // next-intl prints "namespace.key" when a message is missing
    rawKeys: (document.body.innerText.match(/\b(?:[a-z][a-zA-Z]+\.){1,4}[a-z][a-zA-Z]+\b/g) || []).filter((k) => !/^(www|gobert|exemple|example|nom|admin|e2e)\.|\.(cm|com|org|net|fr|en|io|png|jpg|webp)$/.test(k)),
    errorPage: /Application error|Unhandled Runtime Error|This page could not be found/.test(document.body.innerText),
  })).catch(() => ({ overflow: 0, rawKeys: [], errorPage: false }));
  if (mobile && info.overflow > 2) problems.push(`[${label}] ${path} scrolls sideways on phones (${info.overflow}px)`);
  if (info.rawKeys.length) problems.push(`[${label}] ${path} shows untranslated keys: ${[...new Set(info.rawKeys)].slice(0, 5).join(", ")}`);
  if (info.errorPage) problems.push(`[${label}] ${path} shows an error page`);
  return status;
}

const PUBLIC_PAGES = ["/fr", "/en", "/fr/auth", "/fr/directory", "/fr/rent", "/fr/express", "/fr/assistant", "/fr/partners", "/en/partners", "/fr/dashboard"];
const REDIRECTS = ["/fr/map", "/fr/rides", "/fr/account", "/fr/vehicles", "/fr/owner/list-vehicle"];

const browser = await chromium.launch();
const BERTOUA = { latitude: 4.5776, longitude: 13.6852, accuracy: 12 };
const DOUALA = { latitude: 4.0511, longitude: 9.7085, accuracy: 9 };
const phoneCtx = (geolocation = BERTOUA) =>
  browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(geolocation ? { geolocation, permissions: ["geolocation"] } : {}) });
const call = (method, path, body) =>
  fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
const appears = (locator, timeout = 12000) => locator.first().waitFor({ timeout }).then(() => true, () => false);

/** A real PNG picture, drawn by the browser, to upload like a photo from a phone. */
async function picture(page, color) {
  const url = await page.evaluate((c) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    const g = canvas.getContext("2d");
    g.fillStyle = c;
    g.fillRect(0, 0, 1200, 800);
    g.fillStyle = "#fff";
    g.fillRect(300, 300, 600, 200);
    return canvas.toDataURL("image/png");
  }, color);
  return { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1], "base64") };
}

// 1. Visitors: every public page on a phone
{
  const ctx = await phoneCtx();
  const page = await ctx.newPage();
  watch(page, "visitor");
  for (const p of PUBLIC_PAGES) await visit(page, "visitor", p, { mobile: true });
  for (const p of REDIRECTS) {
    const s = await visit(page, "visitor", p, { mobile: true });
    await page.waitForTimeout(3000);
    check(`old link ${p} still works`, s > 0 && s < 400, `${s} → ${page.url().replace(BASE, "")}`);
  }
  await page.goto(`${BASE}/fr/directory`, { waitUntil: "networkidle" });
  const card = page.locator('a[href*="/providers/"]').first();
  await card.waitFor({ timeout: 20000 }).catch(() => undefined);
  if (check("directory lists providers", (await card.count()) > 0)) {
    const href = await card.getAttribute("href");
    await visit(page, "visitor", href, { mobile: true });
    const locked = await page.locator("text=Connectez-vous pour voir les offres").first().waitFor({ timeout: 15000 }).then(() => true, () => false);
    check("provider offers locked for visitors", locked);
    check("visitors get no phone numbers", (await page.locator('a[href^="tel:"]').count()) === 0);
  }
  await ctx.close();
}

// 2. Customer signs up with email + password; the chosen account type survives to the profile step
{
  const ctx = await phoneCtx();
  const page = await ctx.newPage();
  watch(page, "customer-signup");
  await page.goto(`${BASE}/fr/auth`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Client/ }).first().click();
  await page.getByRole("tab", { name: "E-mail" }).click();
  await page.locator("#login-email").fill(`client${Date.now()}@exemple.cm`);
  await page.locator("#password").fill("demo1234");
  await page.getByRole("button", { name: /^Créer mon compte/ }).click();
  await page.locator("#name").waitFor({ timeout: 20000 });
  check("email sign-up → profile step", true);
  check("account type kept on the profile step", (await page.locator('[role="radio"][aria-checked="true"]').textContent())?.includes("Client") ?? false);
  await shot(page, "01-customer-profile-step");
  // Leaving before finishing: any page sends them back to the profile step
  await page.goto(`${BASE}/fr`, { waitUntil: "networkidle" });
  await page.waitForURL(/auth\?step=profile/, { timeout: 15000 }).catch(() => undefined);
  check("unfinished sign-up → sent back to the profile step from home", page.url().includes("step=profile"), page.url().replace(BASE, ""));
  await page.locator("#name").waitFor({ timeout: 20000 });
  await page.getByRole("radio", { name: /Client/ }).click();
  await page.locator("#name").fill("Awa Nkolo");
  await page.locator('input[type="checkbox"]').check();
  check("no town is chosen silently at sign-up", (await page.locator("#city").inputValue()) === "");
  await page.getByRole("button", { name: /^Créer mon compte/ }).click();
  check("main town is required at sign-up", await appears(page.getByText("Choisissez votre ville principale.")));
  await page.getByRole("button", { name: "Utiliser ma position : Bertoua" }).click();
  check("GPS fills in the main town", (await page.locator("#city").inputValue()) === "Bertoua");
  await page.getByRole("button", { name: /^Créer mon compte/ }).click();
  await page.waitForURL((u) => /\/fr\/?$/.test(u.pathname), { timeout: 20000 }).catch(() => undefined);
  check("customer lands on the booking home after sign-up", /\/fr\/?$/.test(new URL(page.url()).pathname), page.url().replace(BASE, ""));
  for (const p of ["/fr", "/fr/dashboard", "/fr/trips", "/fr/profile", "/fr/directory", "/fr/rent", "/fr/express", "/fr/assistant"]) await visit(page, "customer", p, { mobile: true });
  check("customer onboarding page is refused", (await visit(page, "customer", "/fr/onboard"), !page.url().includes("/onboard")), page.url().replace(BASE, ""));
  await ctx.close();
}

// 3. Guest books a ride (no account)
{
  const ctx = await phoneCtx();
  const page = await ctx.newPage();
  watch(page, "guest-booking");
  await page.goto(`${BASE}/fr`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  await page.getByLabel("Départ").fill("Marché");
  await page.getByRole("button", { name: /Marché Central/ }).first().click();
  await page.getByLabel("Arrivée").fill("Hôpital");
  await page.getByRole("button", { name: /Hôpital Régional/ }).first().click();
  const book = page.getByRole("button", { name: /^Réserver .*\d/ }).first();
  await book.waitFor({ timeout: 4000 }).catch(() => undefined); // a price must show within 4 s
  check("fare shown before booking", /\d/.test((await book.textContent().catch(() => "")) ?? ""), ((await book.textContent().catch(() => "")) ?? "").trim());
  await book.click();
  const booked = await page.waitForURL(/booking\?id=/, { timeout: 30000 }).then(() => true, () => false);
  check("guest booking created", booked, page.url().replace(BASE, ""));
  await page.waitForTimeout(2500);
  await shot(page, "02-guest-booking");
  await visit(page, "guest", "/fr/trips", { mobile: true });
  await ctx.close();
}

const lifecycle = {};

// 3b. Cities and GPS: the town follows the phone, and any town can be browsed
{
  const ctx = await phoneCtx(DOUALA);
  const page = await ctx.newPage();
  watch(page, "douala");
  let tiles = 0;
  page.on("request", (r) => /tile\.openstreetmap\.org/.test(r.url()) && tiles++);
  await page.goto(`${BASE}/fr`, { waitUntil: "networkidle" });
  const cityButton = page.getByRole("button", { name: /^Ville : / });
  check("GPS finds the town by itself (Douala)", await appears(page.getByRole("button", { name: /^Ville : Douala/ }), 15000));
  check("pickup set by GPS without any tap", await page.waitForFunction(() => !!document.querySelector('input[aria-label="Départ"]')?.value, null, { timeout: 15000 }).then(() => true, () => false));
  check("GPS precision is shown", await appears(page.getByText("Position GPS précise à ± 9 m")));
  check("quick picks belong to the town", (await page.getByRole("button", { name: "Douala Centre" }).count()) > 0 && (await page.getByRole("button", { name: "Mokolo" }).count()) === 0);
  await page.waitForTimeout(3000);
  check("the map jumps to a far town without downloading everything in between", tiles < 60, `${tiles} map tiles`);
  const dot = await page.locator('.maplibregl-marker[title="GPS"]').boundingBox().catch(() => null);
  const sheet = await page.getByLabel("Planificateur de trajet").or(page.locator("section").filter({ hasText: "Où allez-vous" })).first().boundingBox();
  check("the user's position is visible above the panel", !!dot && !!sheet && dot.y > 60 && dot.y + dot.height < sheet.y, `dot y=${Math.round(dot?.y ?? -1)} | panel y=${Math.round(sheet?.y ?? -1)}`);
  await shot(page, "10-douala-gps");

  // The phone moves about 170 m and the signal gets worse
  await ctx.setGeolocation({ latitude: 4.0526, longitude: 9.7085, accuracy: 90 });
  check("a rough position asks the user to check the pin", await appears(page.getByText(/Position approximative \(± \d+ m\)/), 15000));
  await ctx.setGeolocation(DOUALA);

  // Booking for someone else, in another town
  await page.getByRole("button", { name: "Pour quelqu'un d'autre" }).click();
  check("booking for someone else does not use this phone's position", (await page.getByLabel("Départ").inputValue()) === "");
  await cityButton.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder(/Rechercher une ville/).fill("Sangelima");
  check("towns are found with approximate spelling", await appears(dialog.getByRole("button", { name: /Sangmélima/ })));
  await dialog.getByPlaceholder(/Rechercher une ville/).fill("bertoua");
  await dialog.getByRole("button", { name: /Bertoua/ }).first().click();
  check("another town can be chosen", await appears(page.getByRole("button", { name: /^Ville : Bertoua/ })));
  await page.getByLabel("Départ").fill("Marché");
  await page.getByRole("button", { name: /Marché Central/ }).first().click();
  await page.getByLabel("Arrivée").fill("Hôpital");
  await page.getByRole("button", { name: /Hôpital Régional/ }).first().click();
  const book = page.getByRole("button", { name: /^Réserver .*\d/ }).first();
  await appears(book);
  await book.click();
  check("the passenger's name and phone are required", await appears(page.getByText("Saisissez le nom et le téléphone du passager.")));
  await page.getByLabel("Nom du passager").fill("Maman Rose");
  await page.getByLabel("Téléphone du passager").fill("+237 677 11 22 33");
  await shot(page, "11-book-for-someone-else");
  await book.click();
  const ok = await page.waitForURL(/booking\?id=/, { timeout: 30000 }).then(() => true, () => false);
  const trip = ok ? (await call("GET", `/api/mock/bookings?id=${new URL(page.url()).searchParams.get("id")}`)).json : null;
  check("trip in another town, for someone else", trip?.city === "Bertoua" && trip?.passenger_name === "Maman Rose" && trip?.passenger_phone?.includes("677"), `${trip?.city} / ${trip?.passenger_name}`);

  // Directory: browse towns
  await page.evaluate(() => sessionStorage.removeItem("gobert:city"));
  await page.goto(`${BASE}/fr/directory`, { waitUntil: "networkidle" });
  check("directory opens on the customer's town", await appears(page.getByText("Aucun prestataire vérifié à Douala pour le moment.")));
  await shot(page, "12-directory-empty-town");
  await page.getByRole("button", { name: "Voir toutes les villes" }).click();
  check("all towns together", await appears(page.locator('a[href*="/providers/"]')) && (await appears(page.getByText("Riders et services au Cameroun"))));
  const before = await page.locator('a[href*="/map?rider="], a[href*="/rent?provider="], a[href$="/express"]').count();
  const more = page.getByRole("button", { name: "Afficher plus" });
  if (check("long lists load page by page", await appears(more), `${before} cards`)) {
    await more.click();
    await page.waitForTimeout(1500);
    check("the next page is added", (await page.locator('a[href*="/providers/"] img, a[href*="/providers/"] svg').count()) > 24);
  }
  await page.getByRole("button", { name: /^Ville : / }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Bertoua/ }).first().click();
  check("directory of a chosen town", await appears(page.getByText("Riders et services à Bertoua")));
  const photo = page.locator('a[href*="/providers/"] img').first();
  check("cards show vehicle photos", await appears(photo) && (await photo.evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false)));
  await shot(page, "13-directory-photos");

  // Book one rider directly
  const direct = page.locator('a[href*="/map?rider="]').first();
  const riderId = new URL(await direct.getAttribute("href"), BASE).searchParams.get("rider");
  await visit(page, "douala", `/fr/providers/${riderId}`, { mobile: true });
  check("profile: vehicle gallery and reviews without an account", await appears(page.getByRole("button", { name: /Agrandir la photo 1/ })) && (await appears(page.getByText("Avis des clients"))));
  await page.getByRole("button", { name: /Agrandir la photo 1/ }).click();
  check("photos can be enlarged", await appears(page.getByRole("dialog").locator("img")));
  await shot(page, "14-provider-profile");
  await ctx.close();

  const ctx2 = await phoneCtx();
  const p2 = await ctx2.newPage();
  watch(p2, "direct-booking");
  const online = (await call("GET", "/api/mock/providers/search?city=Bertoua&service=moto&online=1")).json.items[0];
  await p2.goto(`${BASE}/fr/map?rider=${online.id}`, { waitUntil: "networkidle" });
  check("the chosen rider is shown on the planner", await appears(p2.getByText("Votre demande lui sera proposée en premier", { exact: false })));
  await p2.getByLabel("Arrivée").fill("Hôpital");
  await p2.getByRole("button", { name: /Hôpital Régional/ }).first().click();
  const b2 = p2.getByRole("button", { name: /Réserver .*\d/ }).first();
  await appears(b2);
  await shot(p2, "15-direct-booking");
  await b2.click();
  await p2.waitForURL(/booking\?id=/, { timeout: 30000 }).catch(() => undefined);
  const t2 = (await call("GET", `/api/mock/bookings?id=${new URL(p2.url()).searchParams.get("id")}`)).json;
  check("the request goes to the chosen rider first", t2?.requested_provider === online.id && t2?.requested_provider_name === online.display_name, `${t2?.requested_provider_name}`);
  await ctx2.close();

  // Location refused: everything still works by hand
  const ctx3 = await phoneCtx(null);
  const p3 = await ctx3.newPage();
  watch(p3, "no-gps");
  await p3.goto(`${BASE}/fr`, { waitUntil: "networkidle" });
  check("without location, the app explains and stays usable", await appears(p3.getByText(/Localisation désactivée/)) && (await p3.getByLabel("Départ").isEnabled()));
  await shot(p3, "16-no-gps");
  await ctx3.close();
}

// 3d. The service worker shows push messages and wakes open screens
{
  const ctx = await browser.newContext({ permissions: ["notifications"] });
  const page = await ctx.newPage();
  watch(page, "push");
  const cdp = await ctx.newCDPSession(page);
  const reg = new Promise((ok) => cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => e.registrations[0] && ok(e.registrations[0].registrationId)));
  await cdp.send("ServiceWorker.enable");
  await page.goto(`${BASE}/fr/directory`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 }).catch(() => undefined);
  await page.evaluate(() => navigator.serviceWorker.addEventListener("message", (e) => (window.__push = e.data)));
  const deliver = async (data) => cdp.send("ServiceWorker.deliverPushMessage", { origin: BASE, registrationId: await reg, data });
  const shownPush = (title) =>
    page.waitForFunction(async (x) => (await (await navigator.serviceWorker.ready).getNotifications()).some((n) => n.title === x), title, { timeout: 8000 }).then(() => true, () => false);
  await deliver(JSON.stringify({ title: "Nouvelle course", body: "500 FCFA", url: "/fr/dashboard", tag: "trip-1", kind: "trip" }));
  check("push message shown on the phone", await shownPush("Nouvelle course"));
  check("open screens refresh at once", await page.waitForFunction(() => window.__push?.type === "gobert-push" && window.__push.kind === "trip", null, { timeout: 8000 }).then(() => true, () => false));
  await deliver("not json");
  check("an unreadable push message is harmless", await shownPush("GoBert"));
  await ctx.close();
}

// 3c. Reviews: rate a finished rental and delivery; everyone sees them
{
  const ctx = await phoneCtx();
  const page = await ctx.newPage();
  watch(page, "reviews");
  const id = `u-rev${Date.now()}`;
  const phone = "+237699445566";
  await call("POST", "/api/mock/users", { id, phone, full_name: "Grace Tabe", role: "customer", city: "Bertoua" });
  const v = (await call("GET", "/api/mock/rentals?city=Bertoua")).json[0];
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const rental = (await call("POST", "/api/mock/rentals", { vehicle_id: v.id, customer_user_id: id, customer_name: "Grace Tabe", phone, start_date: day(20), end_date: day(21) })).json;
  await call("POST", `/api/mock/rentals/${rental.id}/respond`, { confirm: true, provider_id: v.provider_id });
  for (const status of ["active", "completed"]) await call("POST", `/api/mock/rentals/${rental.id}/status`, { status, provider_id: v.provider_id });
  await page.goto(`${BASE}/fr`, { waitUntil: "domcontentloaded" });
  await page.evaluate(([i, p]) => localStorage.setItem("gobert:session", JSON.stringify({ id: i, phone: p, anonymous: false })), [id, phone]);
  await page.goto(`${BASE}/fr/dashboard`, { waitUntil: "networkidle" });
  check("dashboard reminds the customer to rate", await appears(page.getByText("1 service à noter")));
  await page.getByRole("radio", { name: "4 étoiles" }).click();
  await page.getByLabel("Votre commentaire (facultatif)").fill("Voiture propre. Appelez-moi au 699 44 55 66");
  await page.getByLabel("Votre commentaire (facultatif)").scrollIntoViewIfNeeded();
  await shot(page, "17-rate-rental");
  await page.getByRole("button", { name: "Publier mon avis" }).click();
  check("rental rated from the dashboard", await appears(page.getByText("Merci pour votre avis !")));
  await page.goto(`${BASE}/fr/trips?tab=rentals`, { waitUntil: "networkidle" });
  check("the rating is shown with the rental", await appears(page.getByRole("img", { name: "4/5" })));

  const courier = (await call("GET", "/api/mock/providers/search?service=express&kind=business")).json.items.find((x) => x.service === "express");
  const place = (label, lat, lng) => ({ label, lat, lng });
  const parcel = (await call("POST", "/api/mock/express", { sender_user_id: id, sender_name: "Grace Tabe", sender_phone: phone, receiver_name: "Paul", receiver_phone: "+237677000111", pickup: place("Centre", 4.5774, 13.6846), dropoff: place("Mokolo", 4.5895, 13.6963), size: "small" })).json;
  await call("POST", `/api/mock/express/${parcel.id}/accept`, { provider_id: courier.id });
  await call("POST", `/api/mock/express/${parcel.id}/pickup`, { provider_id: courier.id });
  for (let i = 0; i < 5; i++) await call("POST", `/api/mock/express/${parcel.id}/deliver`, { otp: "0000", provider_id: courier.id });
  await page.goto(`${BASE}/fr/express?id=${parcel.id}`, { waitUntil: "networkidle" });
  check("five wrong codes lock the delivery", await appears(page.getByText(/Trop de codes incorrects/)));
  await page.getByRole("button", { name: "Créer un nouveau code" }).click();
  await page.getByText(/Trop de codes incorrects/).first().waitFor({ state: "detached", timeout: 10000 }).catch(() => undefined);
  const fresh = (await call("GET", `/api/mock/express/${parcel.id}?user=${id}`)).json;
  const delivered = (await call("POST", `/api/mock/express/${parcel.id}/deliver`, { otp: fresh.otp, provider_id: courier.id })).json;
  check("the sender's new code unlocks it", fresh.otp !== parcel.otp && delivered.ok === true);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("radio", { name: "5 étoiles" }).click({ timeout: 15000 });
  await page.getByRole("button", { name: "Publier mon avis" }).click();
  check("delivery rated", await appears(page.getByText("Merci pour votre avis !")));
  await ctx.close();

  const visitor = await phoneCtx();
  const vp = await visitor.newPage();
  watch(vp, "review-reader");
  await visit(vp, "review-reader", `/fr/providers/${v.provider_id}`, { mobile: true });
  check("visitors read the review, author shortened, phone hidden", await appears(vp.getByText("Grace T.")) && (await appears(vp.getByText("Voiture propre. Appelez-moi au •••"))));
  await vp.getByText("Grace T.").first().scrollIntoViewIfNeeded().catch(() => undefined);
  await shot(vp, "18-public-reviews");
  check("strangers cannot rate it", (await call("POST", "/api/mock/reviews", { kind: "rental", id: rental.id, stars: 1, user: "nobody" })).status === 401);
  lifecycle.review = { provider: v.provider_id };
  await visitor.close();
}

// 4. Rider signs up by SMS code; business by phone + password → both go to verification
for (const [kind, label, method] of [["rider", /Rider/, "sms"], ["business", /Prestataire/, "password"]]) {
  const ctx = await phoneCtx();
  const page = await ctx.newPage();
  watch(page, `${kind}-signup`);
  await page.goto(`${BASE}/fr/auth`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: label }).first().click();
  const phone = `6${kind === "rider" ? 9 : 7}${String(Date.now()).slice(-7)}`;
  if (method === "password") {
    await page.getByRole("tab", { name: /mot de passe/ }).click();
    await page.locator("#phone").fill(phone);
    await page.locator("#password").fill("demo1234");
    await page.getByRole("button", { name: /^Créer mon compte/ }).click();
  } else {
    await page.locator("#phone").fill(phone);
    await page.getByRole("button", { name: /Recevoir le code/ }).click();
    await page.locator('input[autocomplete="one-time-code"]').fill("123456");
    await page.getByRole("button", { name: /^Vérifier/ }).click();
  }
  await page.locator("#name").waitFor({ timeout: 20000 });
  await page.locator("#name").fill(kind === "rider" ? "Eric Mbah" : "Est Logistique");
  await page.locator("#city").selectOption("Bertoua");
  await page.locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /Continuer vers la vérification/ }).click();
  const onboard = await page.waitForURL(/onboard/, { timeout: 20000 }).then(() => true, () => false);
  check(`${kind} sign-up (${method}) → verification form`, onboard, page.url().replace(BASE, ""));
  await page.waitForTimeout(1500);
  await shot(page, `03-${kind}-onboard`);
  for (const p of ["/fr/dashboard", "/fr/profile", "/fr/onboard"]) await visit(page, kind, p, { mobile: true });
  check(`unverified ${kind} sees the verification status`, (await page.goto(`${BASE}/fr/dashboard`, { waitUntil: "networkidle" }), await page.waitForTimeout(2000), (await page.locator("text=/vérification|Vérification|dossier/").count()) > 0));

  // Photos are required, and really uploaded through the form
  {
    await page.goto(`${BASE}/fr/onboard`, { waitUntil: "networkidle" });
    const next = page.getByRole("button", { name: /^Suivant|^Continuer/ }).first();
    await next.click();
    check(`${kind}: profile photo is required`, await appears(page.getByText("Cette photo est obligatoire.")));
    await page.locator('input[type="file"]').first().setInputFiles(await picture(page, "#087C55"));
    const preview = await appears(page.getByRole("button", { name: "Retirer la photo 1" }));
    check(`${kind}: profile photo uploaded and shown`, preview && !(await page.getByText("Cette photo est obligatoire.").isVisible().catch(() => false)));
    if (kind === "rider") {
      await next.click();
      await page.getByRole("button", { name: "Moto", exact: true }).click();
      await next.click();
      check("rider: vehicle photos are required", await appears(page.getByText("Ajoutez au moins une photo.")));
    } else check("business: service photos are required", await appears(page.getByText("Ajoutez au moins une photo.")));
    const gallery = page.locator('input[type="file"][multiple]');
    await gallery.setInputFiles([await picture(page, "#F28C28"), await picture(page, "#123D32")]);
    check(`${kind}: several vehicle or service photos uploaded`, await appears(page.getByRole("button", { name: "Retirer la photo 2" })));
    await page.getByRole("button", { name: "Retirer la photo 2" }).scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, `09-${kind}-photos`);
  }

  if (kind === "rider") {
    // Full lifecycle: the new rider's application is submitted, the admin approves it,
    // and the rider's dashboard switches to the live one (go online, earnings).
    const session = await page.evaluate(() => JSON.parse(localStorage.getItem("gobert:session") || "null"));
    const api = (path, body) =>
      fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
    const doc = (type) => ({ id: type, type, name: `${type}.jpg`, size: 1200, data_url: "data:image/png;base64,iVBORw0KGgo=" });
    const toPhoto = async (color) => `data:image/png;base64,${(await picture(page, color)).buffer.toString("base64")}`;
    const [PHOTO_A, PHOTO_B, PHOTO_C] = [await toPhoto("#087C55"), await toPhoto("#F28C28"), await toPhoto("#7c3aed")];
    const draft = await api("/api/mock/registration", {
      user_id: session.id,
      step: 5,
      data: {
        kind: "rider",
        full_name: "Eric Mbah",
        phone: session.phone,
        city: "Bertoua",
        profile_photo: PHOTO_A,
        photos: [PHOTO_B],
        vehicle_type: "moto",
        brand: "Sanya",
        model: "SY 125",
        plate: "ES 123 AB",
        color: "Rouge",
        services: [{ type: "moto", base_price_xaf: 300, zones: ["Bertoua"] }],
        documents: [doc("id_card"), doc("license"), doc("registration")],
      },
    });
    const submitted = await api("/api/mock/registration/submit", { draft_id: draft.json.id });
    check("rider application submitted", submitted.status === 200, String(submitted.status));
    const decided = await api(`/api/mock/admin/providers/${submitted.json.id}/decision`, { decision: "approve" });
    check("admin approves the rider", decided.status === 200, String(decided.status));
    await page.goto(`${BASE}/fr/dashboard`, { waitUntil: "networkidle" });
    const live = await page.locator("text=Vous êtes hors ligne").first().waitFor({ timeout: 20000 }).then(() => true, () => false);
    check("approved rider gets the live dashboard", live);
    check("rider sees the 7-day earnings chart", (await page.locator("text=Mes gains sur 7 jours").count()) > 0);
    await shot(page, "04-rider-approved-dashboard");
    const directory = await fetch(`${BASE}/api/mock/providers`).then((r) => r.json()).catch(() => []);
    const media = await api(`/api/mock/providers/${submitted.json.id}/media`, { user: session.id, photo: PHOTO_C, photos: [PHOTO_C] });
    check("new photos of an approved rider wait for an admin", media.status === 200 && media.json.photo === PHOTO_A && !!media.json.pending_media);
    lifecycle.rider = { id: submitted.json.id, user: session.id, oldPhoto: PHOTO_A, newPhoto: PHOTO_C };
    await page.reload({ waitUntil: "networkidle" });
    check("rider sees that the photos are being checked", await appears(page.getByText(/nouvelles photos attendent la validation/)));
    check("approved rider is now visible to customers", JSON.stringify(directory).includes("ES 123 AB") || JSON.stringify(directory).includes("Eric Mbah"));
  }
  await ctx.close();
}

// 6. Admin console (demo session) — every page
{
  const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
  watch(page, "admin");
  await page.goto(`${ADMIN}${ADMIN_PATH}/login`, { waitUntil: "networkidle" });
  await page.evaluate(() => sessionStorage.setItem("gobert:admin-mock", "1"));
  for (const p of ["/overview", "/providers", "/providers?status=pending", "/providers/new", "/users", "/activity", "/pricing", "/audit", "/ai", "/reviews", "/cities"]) {
    const res = await page.goto(`${ADMIN}${ADMIN_PATH}${p}`, { waitUntil: "networkidle", timeout: 90000 }).catch(() => null);
    await page.waitForTimeout(1500);
    if (!res || res.status() >= 400) problems.push(`[admin] ${p} → HTTP ${res?.status()}`);
    if (page.url().endsWith("/login")) problems.push(`[admin] ${p} bounced to login`);
    if (/Application error|Unhandled Runtime Error/.test(await page.locator("body").innerText())) problems.push(`[admin] ${p} shows an error page`);
  }
  await page.goto(`${ADMIN}${ADMIN_PATH}/providers?status=pending`, { waitUntil: "networkidle" });
  const review = page.locator('a[href*="/providers/"]:not([href$="/new"])').first();
  await review.waitFor({ timeout: 15000 }).catch(() => undefined);
  if (check("admin queue lists the new applications", (await review.count()) > 0)) {
    await review.click();
    await page.waitForURL((u) => /providers\/(?!new)[^/]+$/.test(u.pathname), { timeout: 30000 }).catch(() => undefined);
    // The decision buttons prove the review page rendered with its data.
    const decided = await page.getByRole("button", { name: /Approuver/ }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
    await shot(page, "05-admin-review");
    check("admin opens an application", decided, new URL(page.url()).pathname);
  }
  // Photos, reviews and towns
  {
    const said = (re) => appears(page.locator('[role="status"]').filter({ hasText: re }), 15000);
    const shown = async () => (await call("GET", `/api/mock/providers/${lifecycle.rider.id}`)).json.photo;
    await page.goto(`${ADMIN}${ADMIN_PATH}/providers?status=media`, { waitUntil: "networkidle" });
    check("admin: list of photos to check", await appears(page.locator("tbody tr").filter({ hasText: "Eric Mbah" })));
    check("customers still see the old photo", (await shown()) === lifecycle.rider.oldPhoto);
    await page.goto(`${ADMIN}${ADMIN_PATH}/providers/${lifecycle.rider.id}`, { waitUntil: "networkidle" });
    await appears(page.getByText("Nouvelles photos à valider", { exact: false }));
    await page.getByText("Photos visibles par les clients").scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, "19-admin-photos");
    await page.getByRole("button", { name: "Publier ces photos" }).click();
    check("admin: publish the new photos", await appears(page.getByText("Nouvelles photos publiées.")) && (await shown()) === lifecycle.rider.newPhoto);

    await page.goto(`${ADMIN}${ADMIN_PATH}/reviews`, { waitUntil: "networkidle" });
    const row = page.locator("li").filter({ hasText: "Voiture propre" });
    await row.getByRole("button", { name: "Masquer" }).click();
    await page.getByRole("button", { name: "Confirmer" }).click();
    check("admin: a reason is required to hide a review", await said(/Indiquez le motif/));
    await page.getByLabel("Motif").fill("Test");
    await shot(page, "20-admin-reviews");
    await page.getByRole("button", { name: "Confirmer" }).click();
    const total = async () => (await call("GET", `/api/mock/providers/${lifecycle.review.provider}/reviews`)).json.total;
    check("admin: hidden review disappears for customers", (await said(/Avis masqué/)) && (await total()) === 0);
    await row.getByRole("button", { name: "Rétablir" }).click();
    check("admin: review restored", (await said(/de nouveau visible/)) && (await total()) === 1);

    await page.goto(`${ADMIN}${ADMIN_PATH}/cities`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Ajouter une ville" }).click();
    const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
    await fill("Nom", "Villetest");
    await fill("Latitude", "48.8");
    await fill("Longitude", "2.3");
    await page.getByRole("button", { name: "Enregistrer" }).click();
    check("admin: towns outside Cameroon are refused", await said(/coordonnées au Cameroun/));
    await fill("Latitude", "4,5");
    await fill("Longitude", "11,5");
    await page.getByRole("button", { name: "Enregistrer" }).click();
    const listed = async () => (await call("GET", "/api/mock/cities")).json.some((c) => c.name === "Villetest");
    check("admin: a new town is available to customers at once", (await said(/Villetest enregistrée/)) && (await listed()));
    await shot(page, "21-admin-cities");
    await page.getByRole("button", { name: "Mettre Villetest en pause" }).click();
    check("admin: a paused town is no longer offered", (await said(/en pause/)) && !(await listed()));
  }

  // Show / hide profiles from the console, checked against what customers really get
  {
    const customers = () => fetch(`${BASE}/api/mock/providers`).then((r) => r.json());
    const isDemo = (p) => /^[01]0000000-/.test(p.id);
    const said = (re) => page.locator('[role="status"]').filter({ hasText: re }).waitFor({ timeout: 15000 }).then(() => true, () => false);
    const dialog = page.getByRole("dialog");
    await page.goto(`${ADMIN}${ADMIN_PATH}/providers?status=approved`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Tout masquer" }).waitFor({ timeout: 20000 });
    const before = await customers();
    const demoId = before.find(isDemo)?.id;
    check("demo profiles visible before the test", before.filter(isDemo).length > 0, `${before.filter(isDemo).length} demo, ${before.length} in total`);

    await page.getByRole("button", { name: "Tout masquer" }).click();
    check("admin: hide all demo profiles", await said(/profils? masqués?/));
    const hidden = await customers();
    check("hidden demo profiles are gone for customers", hidden.filter(isDemo).length === 0, `${hidden.length} left`);
    check("real approved riders stay visible", hidden.some((p) => p.display_name === "Eric Mbah"), hidden.map((p) => p.display_name).join(", "));
    check("a hidden profile cannot be opened by its link", (await fetch(`${BASE}/api/mock/providers/${demoId}`)).status === 404);
    check("its offers are closed too", (await fetch(`${BASE}/api/mock/providers/${demoId}/offers`)).status === 404);
    check("demo details are not sent to customers", !("is_demo" in hidden[0]) && !("is_visible" in hidden[0]));
    await shot(page, "07-admin-demo-hidden");

    await page.getByLabel("Visibilité").selectOption("hidden");
    const row = page.locator("tbody tr").filter({ hasText: "Démo" }).first();
    check("admin: filter on hidden profiles", (await row.count()) > 0);
    await row.getByRole("button", { name: "Afficher" }).click();
    check("admin: warning before showing a demo profile", await dialog.waitFor({ timeout: 5000 }).then(() => true, () => false));
    await shot(page, "08-admin-demo-warning");
    await dialog.getByRole("button", { name: "Annuler" }).click();
    check("admin: cancelling changes nothing", (await customers()).filter(isDemo).length === 0);
    await row.getByRole("button", { name: "Afficher" }).click();
    await dialog.getByRole("button", { name: "Oui, afficher" }).click();
    check("admin: show one profile", await said(/^1 profil affiché/));
    check("only that profile is visible to customers", (await customers()).filter(isDemo).length === 1);

    // Same switch on the profile's own page
    const one = (await customers()).find(isDemo);
    await page.goto(`${ADMIN}${ADMIN_PATH}/providers/${one.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Masquer" }).click();
    await page.getByRole("button", { name: "Afficher" }).waitFor({ timeout: 15000 }).catch(() => undefined);
    check("admin: hide from the profile page", (await customers()).filter(isDemo).length === 0);

    // A person with an account has no switch: suspend is used instead
    const real = (await customers()).find((p) => p.display_name === "Eric Mbah");
    await page.goto(`${ADMIN}${ADMIN_PATH}/providers/${real.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Suspendre" }).waitFor({ timeout: 20000 });
    check("admin: no hide button for people with an account", (await page.getByRole("button", { name: /^(Masquer|Afficher)$/ }).count()) === 0);

    await page.goto(`${ADMIN}${ADMIN_PATH}/providers`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Tout afficher" }).click();
    await dialog.getByRole("button", { name: "Oui, afficher" }).click();
    check("admin: show all demo profiles", await said(/profils affichés/));
    check("customers see them again, approved ones only", (await customers()).filter(isDemo).length === before.filter(isDemo).length);
  }

  await page.goto(`${ADMIN}${ADMIN_PATH}/overview`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  await shot(page, "06-admin-overview");
  await page.close();
}

await browser.close();
console.log(results.join("\n"));
console.log(problems.length ? `\nPROBLEMS (${problems.length}):\n${[...new Set(problems)].join("\n")}` : "\nno problems found");
process.exit(results.some((r) => r.startsWith("FAIL")) || problems.length ? 1 : 0);
