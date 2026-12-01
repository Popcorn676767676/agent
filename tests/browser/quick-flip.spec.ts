import { test, expect } from "@playwright/test";

test("Quick Flip can be selected and reviewed while upcoming plans stay locked", async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/session")
        ? { owner: null, csrf: "test" }
        : {},
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();

  for (const name of ["Open Scan", "Momentum", "Net Move"]) {
    await expect(page.getByRole("radio", { name: new RegExp(name) })).toBeEnabled();
  }
  for (const name of ["Drawdown", "Curve Progress"]) {
    const plan = page.getByRole("radio", { name: new RegExp(name) });
    await expect(plan).toBeDisabled();
    await expect(plan).toContainText("Coming soon");
  }

  const quickFlip = page.getByRole("radio", { name: /Net Move/ });
  await expect(quickFlip).toContainText("Short trades. Every cost counted.");
  await quickFlip.click();
  await expect(quickFlip).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: /Open Scan/ })).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "Review my agent" }).click();
  await expect(page.getByRole("dialog")).toContainText("Strategy: Net Move.");
});
