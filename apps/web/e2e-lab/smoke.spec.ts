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
    // The fare comes from estimate_trip() in the local database.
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
