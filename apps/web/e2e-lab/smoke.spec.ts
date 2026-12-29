// Test Lab smoke test: the production build against a local, empty Supabase loaded with FAKE data.
// Run only by the `e2e` job of .github/workflows/test-lab.yml (BASE_URL must be localhost).
import { expect, test, type Page } from "@playwright/test";

const SIGN_IN_LINK = { fr: "Se connecter", en: "Sign in" };

const TEXT = {
  fr: { whereTo: "Où allez-vous ?", town: "Riders et services à Bertoua", book: /^Réserver Moto · [\d\s  .,]+FCFA$/, hospital: "Hôpital Régional", join: "Rejoindre GoBert", signInLink: SIGN_IN_LINK.fr },
  en: { whereTo: "Where to?", town: "Riders and services in Bertoua", book: /^Book Moto · [\d\s  .,]+FCFA$/, hospital: "Hôpital Régional", join: "Join GoBert", signInLink: SIGN_IN_LINK.en },
} as const;

/** Nothing leaves the lab machine: public map, search and routing services are blocked. */
async function localOnly(page: Page, errors: string[]) {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  page.on("pageerror", (e) => errors.push(e.message));
}

for (const locale of ["fr", "en"] as const) {
  const t = TEXT[locale];

  test(`${locale}: home finds the town by GPS and quotes a real price`, async ({ page }) => {
    const errors: string[] = [];
    await localOnly(page, errors);
    await page.goto(`/${locale}`);
    await expect(page.getByRole("heading", { name: t.whereTo })).toBeVisible();
    await expect(page.getByRole("button", { name: /Bertoua/ }).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: t.hospital }).first().click();
    // The fare is a signed quote from quote_trip() in the local database (no number before it arrives).
    await expect(page.getByRole("button", { name: t.book })).toBeVisible({ timeout: 20_000 });
    expect(errors).toEqual([]);
  });

  test(`${locale}: directory lists the town's approved providers`, async ({ page }) => {
    const errors: string[] = [];
    await localOnly(page, errors);
    await page.goto(`/${locale}/directory`);
    await expect(page.getByText(t.town).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('a[href*="/providers/"]').first()).toBeVisible({ timeout: 20_000 });
    // Visitors never get phone links.
    await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`${locale}: sign-in page loads and leads to the phone form`, async ({ page }) => {
    const errors: string[] = [];
    await localOnly(page, errors);
    const res = await page.goto(`/${locale}/auth`);
    expect(res?.status()).toBe(200);
    // First screen: new users choose an account type; existing users follow the sign-in link.
    await expect(page.getByRole("heading", { name: t.join })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: t.signInLink, exact: true }).click();
    await expect(page.locator("#phone")).toBeVisible({ timeout: 20_000 });
    expect(errors).toEqual([]);
  });
}

// The fonts ship with the app (app/fonts). Every outside request is blocked here, so this only
// passes if headings and body text really render with the bundled files, not a system fallback.
test("bundled fonts load and are used", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.goto("/fr");
  await expect(page.getByRole("heading", { name: TEXT.fr.whereTo })).toBeVisible();
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    const h = document.querySelector("h1, h2") as HTMLElement;
    return {
      loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "")),
      body: getComputedStyle(document.body).fontFamily,
      heading: getComputedStyle(h).fontFamily,
    };
  });
  expect(fonts.loaded).toEqual(expect.arrayContaining(["heading", "body"]));
  expect(fonts.body).toMatch(/^"?body"?,/);
  expect(fonts.heading).toMatch(/^"?heading"?,/);
  expect(errors).toEqual([]);
});

// ------------------------------------------------------------------ assistant (Phase 2, L2)
// Kept as a separate block so it merges cleanly with other changes to this file.
// The assistant answers from search_knowledge() in the lab database: no AI provider, and every
// outside request is blocked, so these pass only if the database search really answers.
const ASSISTANT = {
  fr: {
    pricing: "Quels sont les tarifs ?",
    priceAnswer: /Prix indicatifs pour un trajet de 5 km[\s\S]*Moto : [\d\s  ]+ FCFA[\s\S]*Camion : [\d\s  ]+ FCFA/,
    book: "Comment réserver une course ?",
    bookAnswer: /Où allez-vous/,
    unknown: "zzz qwerty xylophone",
    noMatch: "Je n'ai pas encore de réponse",
  },
  en: {
    pricing: "What are the prices?",
    priceAnswer: /Typical prices for a 5 km trip[\s\S]*Moto: [\d,]+ FCFA[\s\S]*Truck: [\d,]+ FCFA/,
    book: "How do I book a ride?",
    bookAnswer: /Where to\?/,
    unknown: "zzz qwerty xylophone",
    noMatch: "I don't have an answer to that yet",
  },
} as const;
const OFFLINE_TEXT = /I'm offline right now|Je suis hors ligne pour le moment|can't search right now|ne peux pas chercher/;

for (const locale of ["fr", "en"] as const) {
  const a = ASSISTANT[locale];

  test(`${locale}: assistant answers suggested questions from the database`, async ({ page }) => {
    const errors: string[] = [];
    await localOnly(page, errors);
    await page.goto(`/${locale}/assistant`);

    // Suggested question: live prices from estimate_trip().
    await page.getByRole("button", { name: a.pricing }).click();
    const answers = page.getByTestId("assistant-answer");
    await expect(answers.first()).toContainText(a.priceAnswer, { timeout: 20_000 });

    // Typed question: a knowledge row in the visitor's language.
    await page.getByRole("textbox").fill(a.book);
    await page.getByRole("textbox").press("Enter");
    await expect(answers.nth(1)).toContainText(a.bookAnswer, { timeout: 20_000 });

    // Unknown question: built-in answers and a person to talk to, never "offline".
    await page.getByRole("textbox").fill(a.unknown);
    await page.getByRole("textbox").press("Enter");
    await expect(answers.nth(2)).toContainText(a.noMatch, { timeout: 20_000 });
    await expect(answers.nth(2).locator('a[href="mailto:support@gobert.online"]')).toBeVisible();

    await expect(page.getByText(OFFLINE_TEXT)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
