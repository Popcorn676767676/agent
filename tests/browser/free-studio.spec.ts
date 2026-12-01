import { test, expect } from "@playwright/test";
test("studio-only hosting explains limits, persists a draft and never requests the wallet", async ({
  page,
}) => {
  await page.route("**/api/health", (route) =>
    route.fulfill({
      json: {
        status: "blocked",
        deployment: "studio-only",
        blockers: ["Backend not connected"],
        services: [],
      },
    }),
  );
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { owner: null } }),
  );
  await page.addInitScript(() => {
    (window as any).walletRequests = 0;
    (window as any).ethereum = {
      request: async () => {
        (window as any).walletRequests++;
        throw new Error("Must not open wallet");
      },
    };
  });
  await page.goto("/");
  await expect(
    page.getByText("Studio preview.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .first()
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Wallet sign-in is not available",
  );
  expect(await page.evaluate(() => (window as any).walletRequests)).toBe(0);
  await page.getByRole("button", { name: /Save draft/i }).click();
  expect(
    await page.evaluate(() => localStorage.getItem("loopi-draft")),
  ).toBeTruthy();
  await page.reload();
  await expect(
    page.getByText("Studio preview.", { exact: true }),
  ).toBeVisible();
});
