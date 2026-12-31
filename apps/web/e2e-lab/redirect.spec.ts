// Test Lab: L20. After signing in (here: continuing as a guest), `next` may only lead to a page
// of this site. Every outside request is blocked, so a redirect that escapes would fail to load
// and leave the page on another origin.
import { expect, test } from "@playwright/test";

const HOSTILE = [
  "//evil.example",
  "/\\evil.example",
  "/\t/evil.example",
  "/\n/evil.example",
  "https:evil.example",
  "https://evil.example/fr",
  "javascript:alert(document.domain)",
  "%2F%2Fevil.example",
];

for (const next of HOSTILE) {
  test(`next=${JSON.stringify(next)} stays on GoBert`, async ({ page, baseURL }) => {
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
    await page.goto(`/fr/auth?next=${next.startsWith("%") ? next : encodeURIComponent(next)}`);
    await page.getByRole("button", { name: "Continuer en invité" }).click();
    await page.waitForURL((u) => !u.pathname.endsWith("/auth"), { timeout: 20_000 });
    const origin = new URL(baseURL!).origin;
    expect(new URL(page.url()).origin).toBe(origin);
    expect(new URL(page.url()).hostname).not.toContain("evil.example");
    expect(dialogs).toEqual([]);
  });
}

test("an internal next is still honoured", async ({ page }) => {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());
  await page.goto(`/fr/auth?next=${encodeURIComponent("/fr/directory")}`);
  await page.getByRole("button", { name: "Continuer en invité" }).click();
  await page.waitForURL(/\/fr\/directory/, { timeout: 20_000 });
});

