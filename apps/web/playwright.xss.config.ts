import { defineConfig, devices } from "@playwright/test";

// Test Lab, Phase 6: script injection in the admin console and public pages (e2e-xss/).
// Both apps run on this machine against the local lab Supabase.
export default defineConfig({
  testDir: "./e2e-xss",
  timeout: 60_000,
  retries: 0,
  workers: 2,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: { screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: [{ name: "desktop-1280", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } }],
});
