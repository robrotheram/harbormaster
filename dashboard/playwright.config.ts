import { defineConfig } from "@playwright/test";
const firefoxSpecs = "**/*-firefox.spec.ts";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.*",
  projects: [
    {
      name: "chromium",
      testIgnore: firefoxSpecs,
      use: { browserName: "chromium" },
    },
    {
      name: "firefox",
      testMatch: firefoxSpecs,
      use: { browserName: "firefox" },
    },
  ],
  timeout: 30000,
  retries: process.env.CI ? 1 : 0,
  fullyParallel: true,
  workers: process.env.CI ? 1 : 2,
  use: {
    baseURL: "http://127.0.0.1:4173",
    headless: true,
    actionTimeout: 15000,
    trace: process.env.CI ? "on-first-retry" : "retain-on-failure",
  },
  outputDir: "artifacts/test-results",
  reporter: [["list"]],
  webServer: {
    command:
      process.env.DASHBOARD_PREBUILT === "1"
        ? "node tests/host.mjs"
        : "npm run build && node tests/host.mjs",
    url: "http://127.0.0.1:4173/app/",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
