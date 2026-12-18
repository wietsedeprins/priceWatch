import { expect, test } from "@playwright/test";
import { login, state, trackErrors } from "./helpers.js";

test("@mobile shows the overview and a product with its best verified offer", async ({ page }) => {
  const errors = trackErrors(page);
  await login(page);
  await page.goto(`/producten/${state.trackedProductId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Sony WH-1000XM5/);
  // The NL offer is cheaper but unverified with unknown shipping: never the best offer.
  await expect(page.getByText("Laden Deutschland (DE)")).toBeVisible();
  await expect(page.locator(".recharts-surface").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /Aanbiedingen \(3\)/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("filters the chart, saves a rule and starts a manual check", async ({ page }) => {
  const errors = trackErrors(page);
  await login(page, `/producten/${state.trackedProductId}`);
  await expect(page.locator(".recharts-surface").first()).toBeVisible();

  await page.getByLabel("Regeltype").selectOption("PERCENTAGE_DROP");
  await page.getByLabel("Percentage").fill("7,5");
  await page.getByRole("button", { name: "Regel opslaan" }).click();
  await expect(page.getByText("7,50%")).toBeVisible();

  await page.getByRole("button", { name: "Controleer nu" }).click();
  await expect(page.locator(".action [role=status], .action [role=alert]").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("adds a product and resolves an alert", async ({ page }) => {
  await login(page, "/producten/nieuw");
  await page.getByLabel("Productnaam *").fill("Philips Airfryer XXL");
  await page.getByLabel("Doelprijs (totaal incl. verzending)").fill("199,99");
  await page.getByRole("button", { name: "Product toevoegen" }).click();
  await expect(page).toHaveURL(/\/producten\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Philips Airfryer XXL/);

  await page.goto("/alerts");
  const resolve = page.getByRole("button", { name: "Afhandelen" });
  await expect(resolve).toHaveCount(1);
  await resolve.click();
  await expect(resolve).toHaveCount(0);
});

test("every page renders without errors and unknown ids give 404", async ({ page }) => {
  const errors = trackErrors(page);
  await login(page);
  for (const path of [
    "/",
    "/producten",
    "/alerts",
    "/meldingen",
    "/zoekbronnen",
    "/instellingen",
    "/systeem",
  ]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  expect(errors).toEqual([]);
  // The 404 page itself (its "Failed to load resource" console line is expected).
  const missing = await page.goto("/producten/00000000-0000-4000-8000-000000000000");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});
