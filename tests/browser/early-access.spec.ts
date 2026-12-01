import { test, expect } from "@playwright/test";
import { EARLY_ACCESS_ENABLED } from "../../shared/early-access";

test.skip(!EARLY_ACCESS_ENABLED, "The public studio is open.");
test("both sections show the application form, validate, and confirm only saved requests", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Good things start small." })).toBeVisible();
  await page.getByRole("button", { name: "Request early access", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("valid wallet address");
  await page.getByLabel("Wallet address", { exact: true }).fill("0x1234567890123456789012345678901234567890");
  await page.route("**/api/early-access", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  await page.getByRole("button", { name: "Request early access", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("couldn't save");
  await page.unroute("**/api/early-access");
  await page.route("**/api/early-access", route => route.fulfill({ json: { received: true } }));
  await page.getByRole("button", { name: "Request early access", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're on the list." })).toBeVisible();
  await page.getByRole("button", { name: "My agents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're on the list." })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Wallet address", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/early-access-${test.info().project.name}.png`, fullPage: true });
});
test("direct agent URL and launch cannot reveal the studio", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("loopi-navigation", JSON.stringify({ page: "detail", agentId: "existing-agent" })));
  await page.goto("/myagents");
  await expect(page.getByLabel("Wallet address", { exact: true })).toBeVisible();
  await page.goto("/launch");
  await expect(page.getByLabel("Wallet address", { exact: true })).toBeVisible();
});

