import { test, expect } from "@playwright/test";

test("public visitors can open the studio and agents without an application", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Request early access", exact: true })).toHaveCount(0);
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await navigation.getByRole("button", { name: "Agent studio", exact: true }).click();
  await expect(page.locator(".studio-screen")).toBeVisible();
  await page.reload();
  await expect(page.locator(".studio-screen")).toBeVisible();
  await expect(page.getByLabel("Wallet address", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/public-studio-${test.info().project.name}.png`, fullPage: true });
  await navigation.getByRole("button", { name: /My agents/ }).click();
  await expect(page.getByRole("button", { name: "Request early access", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("former restricted routes open the public application", async ({ page }) => {
  for (const path of ["/agentstudio", "/myagents", "/recording"]) {
    await page.goto(path);
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Agent studio", exact: true }).click();
    await expect(page.locator(".studio-screen")).toBeVisible();
    await expect(page.getByRole("button", { name: "Request early access", exact: true })).toHaveCount(0);
  }
});
