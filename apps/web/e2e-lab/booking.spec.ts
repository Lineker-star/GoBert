// Test Lab: booking from the trip planner as a guest (findings L7, L8, L10, L12).
// Runs against the local lab database (fake seed): approved riders online are moto and tricycle
// only, so taxi and truck have nobody online. Every outside request is blocked.
import { expect, test, type Page } from "@playwright/test";

// No GPS here: the customer picks both places from the landmark list, as on a phone with location off.
test.use({ geolocation: undefined, permissions: [] });

async function localOnly(page: Page, errors: string[]) {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  page.on("pageerror", (e) => errors.push(e.message));
}

/** Two taps on landmarks give a pickup AND a destination (L8: the second tap must not replace the first). */
async function pickTwoLandmarks(page: Page) {
  await page.getByRole("button", { name: "Hôpital Régional" }).first().click();
  await page.getByRole("button", { name: "Mokolo" }).first().click();
  const places = [await page.getByRole("textbox", { name: "Départ", exact: true }).inputValue(), await page.getByRole("textbox", { name: "Arrivée", exact: true }).inputValue()].sort();
  expect(places).toEqual(["Hôpital Régional", "Mokolo"]);
  await expect(page.getByRole("radiogroup", { name: "Choisissez un véhicule" })).toBeVisible();
}

test("a guest must give a phone number, then books and finds the trip in 'My trips'", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.goto("/fr?vehicle=moto");
  await pickTwoLandmarks(page);
  const book = page.getByRole("button", { name: /FCFA/ }).first();
  await expect(book).toBeVisible({ timeout: 20_000 });

  await book.click();
  await expect(page.getByText("Saisissez un numéro que le rider peut appeler")).toBeVisible();
  expect(page.url()).not.toContain("/booking");

  await page.getByPlaceholder("Votre numéro de téléphone").fill("690 00 00 01");
  await book.click();
  await page.waitForURL(/\/fr\/booking\?id=/, { timeout: 20_000 });

  await page.goto("/fr/trips");
  await expect(page.getByText("Mokolo").first()).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
});

test("?service=ride preselects the taxi, and with no taxi online the customer can ask to be notified or call", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.goto("/fr?service=ride");
  await pickTwoLandmarks(page);
  await expect(page.getByRole("radiogroup", { name: "Choisissez un véhicule" }).getByRole("radio", { checked: true })).toContainText("Taxi");

  const panel = page.getByTestId("no-rider");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByRole("link")).toHaveAttribute("href", "/fr/directory?service=ride");
  await panel.getByRole("button", { name: "Me prévenir quand un rider est en ligne" }).click();
  await expect(panel.getByRole("status")).toContainText("C'est noté", { timeout: 15_000 });
  // Booking stays possible.
  await expect(page.getByRole("button", { name: /FCFA/ }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("with moto riders online, no 'nobody online' panel is shown", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.goto("/fr?vehicle=moto");
  await pickTwoLandmarks(page);
  await expect(page.getByRole("button", { name: /FCFA/ }).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("no-rider")).toHaveCount(0);
  expect(errors).toEqual([]);
});
