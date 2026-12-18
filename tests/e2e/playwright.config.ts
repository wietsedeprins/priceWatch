import { defineConfig, devices } from "@playwright/test";

/**
 * E2E tests against the production Docker stack (Caddy HTTPS -> web/MCP -> API -> DB/Redis),
 * started by `bash tests/e2e/stack.sh up`. Locally Caddy uses its own CA for "localhost",
 * hence ignoreHTTPSErrors.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "https://localhost",
    ignoreHTTPSErrors: true,
    locale: "nl-BE",
    timezoneId: "Europe/Brussels",
    trace: "off",
    screenshot: "only-on-failure",
    ...(process.env.E2E_CHROMIUM_PATH
      ? { launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH } }
      : {}),
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
});
