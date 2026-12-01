import { test, expect } from "@playwright/test";
test("section URLs survive refresh and back/forward navigation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();
  await expect(page).toHaveURL(/\/agentstudio$/);
  await page.getByRole("button", { name: "My agents", exact: true }).click();
  await expect(page).toHaveURL(/\/myagents$/);
  await page.reload();
  await expect(page.getByLabel("Wallet address", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/agentstudio$/);
  await expect(page.getByRole("button", { name: "Agent studio", exact: true })).toHaveClass("current");
  await page.goForward();
  await expect(page).toHaveURL(/\/myagents$/);
  await page.goto("/admin");
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
});
test("password login uses the protected API and never stores the password in the browser", async ({ page }) => {
  await page.route("**/api/admin/session", route => route.fulfill({ status: 401, json: { error: "Sign in" } }));
  await page.route("**/api/admin/login", route => {
    const valid = route.request().postDataJSON().password === "test-only-password";
    return route.fulfill({ status: valid ? 200 : 401, json: valid ? { authenticated: true, csrf: "token" } : { error: "Incorrect password" } });
  });
  await page.route("**/api/admin/early-access", route => route.fulfill({ json: { total: 7, pending: 7, latest: null } }));
  await page.goto("/jgds.kg41");
  await page.getByLabel("Password", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Incorrect password");
  await page.getByLabel("Password", { exact: true }).fill("test-only-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator(".admin-total strong")).toHaveText("7");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("test-only-password");
});
