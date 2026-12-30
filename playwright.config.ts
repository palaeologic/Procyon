import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  // Not a name that `bun test` would pick up.
  testMatch: "*.e2e.ts",
  outputDir: ".local/playwright",
  // There is one demo on one port, so the tests take turns.
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:8061", channel: "chrome", viewport: { width: 1440, height: 900 }, locale: "en-GB", timezoneId: "UTC",
    trace: "retain-on-failure", screenshot: "only-on-failure",
  },
});
