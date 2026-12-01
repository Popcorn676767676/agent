import { expect, test } from "@playwright/test";

test("admin shows real API totals, refreshes, and clears data on expired access", async ({ page }) => {
  let total = 128, expired = false;
  await page.route("**/api/admin/session", route => route.fulfill({ json: { authenticated: true, csrf: "csrf" } }));
  await page.route("**/api/admin/early-access", route => route.fulfill(expired ? { status: 401, json: { error: "Session expired. Sign in again" } } : { json: { total, pending: 100, latest: "2026-10-21T12:00:00.000Z" } }));
  await page.goto("/jgds.kg41");
  await expect(page.locator(".admin-total strong")).toHaveText("128");
  total = 129;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.locator(".admin-total strong")).toHaveText("129");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/admin-${test.info().project.name}.png`, fullPage: true });
  expired = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Session expired");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(page.locator(".admin-stats")).toHaveCount(0);
});
test("visitors see sign-in and never request admin totals", async ({ page }) => {
  let requested = false;
  await page.route("**/api/admin/session", route => route.fulfill({ status: 401, json: { error: "Sign in" } }));
  await page.route("**/api/admin/early-access", route => { requested = true; return route.fulfill({ status: 401, json: {} }); });
  await page.goto("/jgds.kg41");
  await expect(page.getByRole("heading", { name: "Administrator sign-in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  expect(requested).toBe(false);
});

