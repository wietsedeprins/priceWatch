import { expect, type Page } from "@playwright/test";
import { loadState } from "./state.js";

export const state = loadState();

/** Log in through the real login form (Caddy -> web BFF -> API). */
export async function login(page: Page, next = "/"): Promise<void> {
  await page.goto(next);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("E-mailadres").fill(state.email);
  await page.getByLabel("Wachtwoord").fill(state.password);
  await page.getByRole("button", { name: "Aanmelden" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/**
 * Browsers refuse to register a service worker over a certificate they do not trust, even
 * with ignoreHTTPSErrors. The E2E stack uses Caddy's local CA for "localhost", so the
 * browser's own console line about the script is expected here (production has a Let's
 * Encrypt certificate). The app itself handles the refusal (no unhandled rejection).
 */
const LOCAL_CA_NOISE = /SSL certificate error occurred when fetching the script/;

/** Collects uncaught page errors and console errors during a test. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !LOCAL_CA_NOISE.test(m.text())) errors.push(m.text());
  });
  return errors;
}
