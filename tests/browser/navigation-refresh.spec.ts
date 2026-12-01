import { test, expect } from "@playwright/test";
import { DEFAULT_CONFIG } from "../../shared/config";
test("refresh keeps sections and the selected agent", async ({ page }) => {
  const agent = {
    id: "refresh-agent",
    owner: "0x" + "11".repeat(20),
    wallet: null,
    version: 1,
    status: "draft",
    config: DEFAULT_CONFIG,
    profile: { name: "Refresh Milo", avatar: "lime", description: "Test" },
  };
  let authenticated = true;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let json: any = {};
    if (path.endsWith("/session"))
      json = { owner: authenticated ? agent.owner : null, csrf: "test" };
    else if (path.endsWith("/health")) json = { status: "ready" };
    else if (path.endsWith("/agents")) json = [agent];
    else if (path.endsWith("/agents/refresh-agent"))
      json = {
        agent,
        balance: "0",
        totals: { gas: "0", realized: "0" },
        positions: [],
        transactions: [],
        decisions: [],
      };
    await route.fulfill({ json });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Agent studio" })
    .click();
  await page.reload();
  await expect(page.locator(".studio-screen")).toBeVisible();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: /My agents/ })
    .click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: /Refresh Milo/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Refresh Milo/ }).click();
  await expect(page.getByRole("heading", { name: "Refresh Milo", level: 1 })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Refresh Milo", exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Edit settings", exact: true }).click();
  await expect(page.getByText("AGENT STUDIO / EDIT AGENT")).toBeVisible();
  await page.reload();
  await expect(page.getByText("AGENT STUDIO / EDIT AGENT")).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await navigation.getByRole("button", { name: "Home", exact: true }).click();
  await navigation.getByRole("button", { name: "Agent studio", exact: true }).click();
  await expect(page.getByText("AGENT STUDIO / EDIT AGENT")).toHaveCount(0);
  await expect(page.locator(".studio-screen")).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("loopi-navigation")!))).toEqual({ page: "studio" });
  await page.reload();
  await expect(page.getByText("AGENT STUDIO / EDIT AGENT")).toHaveCount(0);
  await navigation.getByRole("button", { name: /My agents/ }).click();
  await page.getByRole("button", { name: /Refresh Milo/ }).click();
  await expect(page.getByRole("heading", { name: "Refresh Milo", exact: true, level: 1 })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("loopi-navigation")!))).toEqual({ page: "detail", agentId: agent.id });
  authenticated = false;
  await page.reload();
  await expect(
    page.getByText("Connect your wallet to view this agent."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Your agent", exact: true }),
  ).toBeVisible();
});
