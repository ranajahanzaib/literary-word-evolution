import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./apps/web/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: "list",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions:
      process.env.PLAYWRIGHT_CHROMIUM_CHANNEL === "chrome"
        ? { channel: "chrome" }
        : {},
    ...devices["Desktop Chrome"],
  },
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command:
          "pnpm --filter web exec next start --hostname 127.0.0.1 --port 3100",
        url: "http://127.0.0.1:3100/settings",
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
