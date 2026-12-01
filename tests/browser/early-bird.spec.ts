import { test, expect } from "@playwright/test";

test("Early Bird keeps its name and description with fixed exits in review", async ({
  page,
}) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/session")
        ? { owner: null, csrf: "test" }
        : {},
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();
  const earlyBird = page.getByRole("radio", { name: /Open Scan/ });
  await expect(earlyBird).toContainText("Fresh launches. Thoughtful entries.");
  await earlyBird.click();
  await expect(
    page.getByLabel("Minimum market liquidity (HYPE)", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Review my agent" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("loss trigger 5%, take profit 10%");
  await dialog
    .getByText("Edit strategy and protection settings", { exact: true })
    .click();
  await expect(dialog.getByLabel("Stop Loss (%)", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    dialog.getByLabel("Take Profit (%)", { exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByLabel("Max Hold (seconds)", { exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByLabel("Max Gas (HYPE)", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `artifacts/early-bird-fixed-exits-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.getByRole("radio", { name: /Momentum/ }).click();
  await expect(
    page.getByLabel("Minimum market liquidity (HYPE)", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Review my agent" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "loss trigger 7%, take profit 15%",
  );
});
