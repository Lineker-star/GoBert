import { defineConfig, devices } from "@playwright/test";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";
// The lab only ever tests this machine.
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(BASE_URL)) throw new Error(`Refusing non-local BASE_URL: ${BASE_URL}`);

const bertoua = { geolocation: { latitude: 4.5776, longitude: 13.6852, accuracy: 12 }, permissions: ["geolocation"] };

export default defineConfig({
  testDir: "./e2e-lab",
  timeout: 60_000,
  retries: 0,
  workers: 2,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: { baseURL: BASE_URL, screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: [
    { name: "mobile-360", use: { ...devices["Pixel 5"], viewport: { width: 360, height: 780 }, ...bertoua } },
    { name: "desktop-1280", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, ...bertoua } },
  ],
});
