import { defineConfig } from "@playwright/test";
import { APP_URL } from "./e2e/ports.ts";

/** The real app in a browser: `npm run test:e2e`. What it runs against is started by e2e/stack.ts. */
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/stack.ts",
  outputDir: ".e2e-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 2 : 4,
  // one more try on CI, where it is reported as flaky and leaves a trace
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: APP_URL, viewport: { width: 402, height: 874 }, colorScheme: "dark", timezoneId: "Asia/Kolkata", trace: "on-first-retry", screenshot: "only-on-failure" },
});
