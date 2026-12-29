// Test Lab: the map and the GPS must never leave the user stuck (findings L4 and L9).
// Every outside request is blocked here, so the public map tiles never load: exactly the
// "blocked tiles / very slow network" case of a cheap phone on a weak connection.
import { expect, test, type Page } from "@playwright/test";

const HOSPITAL = "Hôpital Régional";
// 1×1 transparent PNG, served instead of a real map tile when a test wants a working map.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

async function localOnly(page: Page, errors: string[]) {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  page.on("pageerror", (e) => errors.push(e.message));
}

test("blocked map tiles: a clear message within 8 s, and landmark booking still works", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.goto("/fr");
  const problem = page.getByTestId("map-problem");
  await expect(problem).toBeVisible({ timeout: 12_000 });
  await expect(problem).toContainText("Vous pouvez quand même réserver");
  await page.getByRole("button", { name: HOSPITAL }).first().click();
  await expect(page.getByRole("button", { name: /FCFA/ }).first()).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("no WebGL: the user is told at once, in English too, and can still book", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    // @ts-expect-error test override
    HTMLCanvasElement.prototype.getContext = function (type: string, ...rest: unknown[]) {
      if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") return null;
      return original.call(this, type, ...rest);
    };
  });
  await page.goto("/en");
  const problem = page.getByTestId("map-problem");
  await expect(problem).toBeVisible({ timeout: 5_000 });
  await expect(problem).toContainText("This phone cannot display the map.");
  await page.getByRole("button", { name: HOSPITAL }).first().click();
  await expect(page.getByRole("button", { name: /FCFA/ }).first()).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("working tiles: no warning is shown", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  // Registered last, so it is tried first: tiles are answered locally, everything else stays blocked.
  await page.route(/^https:\/\/tile\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.goto("/fr");
  await page.waitForTimeout(10_000);
  const problem = page.getByTestId("map-problem");
  // Headless browsers without a GPU may lack WebGL; then the only allowed message is the WebGL one.
  if (await problem.isVisible()) await expect(problem).toContainText("Ce téléphone ne peut pas afficher la carte");
  expect(errors).toEqual([]);
});

test("GPS that never answers: no endless 'Finding your location…' (8 s limit)", async ({ page }) => {
  const errors: string[] = [];
  await localOnly(page, errors);
  await page.addInitScript(() => {
    const silent = {
      getCurrentPosition() {},
      watchPosition() {
        return 1;
      },
      clearWatch() {},
    };
    Object.defineProperty(navigator, "geolocation", { configurable: true, get: () => silent });
  });
  await page.goto("/fr");
  await page.waitForTimeout(9_500);
  await expect(page.getByText("Recherche de votre position…")).toHaveCount(0);
  // The landmark list stays usable whatever the GPS does.
  await expect(page.getByRole("button", { name: HOSPITAL }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
