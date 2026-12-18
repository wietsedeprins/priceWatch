import { expect, test } from "@playwright/test";
import { login, state, trackErrors } from "./helpers.js";

test("@mobile redirects to the login page and signs in", async ({ page, context }) => {
  const errors = trackErrors(page);
  await login(page, "/producten");
  await expect(page).toHaveURL(/\/producten$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const cookie = (await context.cookies()).find((c) => c.name === "pw_session");
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Strict" });
  // The token never reaches scripts.
  expect(await page.evaluate(() => document.cookie)).not.toContain("pws_");
  expect(errors).toEqual([]);
});

test("refuses a wrong password with a generic message", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("E-mailadres").fill(state.email);
  await page.getByLabel("Wachtwoord").fill("definitely-not-the-password");
  await page.getByRole("button", { name: "Aanmelden" }).click();
  await expect(page.locator("form [role=alert]")).toHaveText("Aanmelden mislukt.");
  await expect(page).toHaveURL(/\/login/);
});

test("signs out and revokes the session", async ({ page, context }) => {
  await login(page);
  const token = (await context.cookies()).find((c) => c.name === "pw_session")?.value;
  expect(token).toBeTruthy();
  await page.getByRole("button", { name: "Afmelden" }).click();
  await expect(page).toHaveURL(/\/login/);
  // Re-using the old cookie does not work: the session was revoked server-side.
  await context.addCookies([
    { name: "pw_session", value: token!, domain: "localhost", path: "/", secure: true },
  ]);
  await page.goto("/producten");
  await expect(page).toHaveURL(/\/login/);
});
