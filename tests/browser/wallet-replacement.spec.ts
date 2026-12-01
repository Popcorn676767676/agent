import { test, expect } from "@playwright/test";
import { DEFAULT_CONFIG } from "../../shared/config";
import { walletExecutionProblem } from "../../shared/wallet-version";

test("v3 keeps withdrawals available and explains replacement instead of asking for more funding", async ({
  page,
}) => {
  const agent = {
    id: "replacement",
    owner: "0x" + "11".repeat(20),
    wallet: "0x" + "22".repeat(20),
    status: "error",
    error: "Temporary service outage; waiting for verified recovery",
    version: 1,
    config: DEFAULT_CONFIG,
    profile: { name: "Milo replacement", avatar: "lime", description: "" },
  };
  let previews = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let json: any = {};
    if (path.endsWith("/session")) json = { owner: agent.owner, csrf: "test" };
    else if (path.endsWith("/health"))
      json = { status: "ready", walletSetupReady: true };
    else if (path.endsWith("/agents")) json = [agent];
    else if (path.endsWith("/wallet-status"))
      json = {
        wallet: agent.wallet,
        walletVersion: 3,
        selfFunded: true,
        paused: false,
        policyApproved: true,
        funded: true,
        balance: "220000000000000",
        gasDeposit: "0",
        withdrawableETH: "220000000000000",
        executionProblem: walletExecutionProblem(3),
      };
    else if (path.endsWith("/preview")) previews++;
    else if (path.endsWith("/agents/replacement"))
      json = {
        agent,
        balance: "220000000000000",
        totals: { gas: "0", realized: "0" },
        positions: [],
        transactions: [],
        decisions: [],
      };
    await route.fulfill({ json });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: /My agents/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Milo replacement/ }).click();
  await page
    .getByRole("button", { name: "Manage wallet", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Withdraw all ETH", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Create corrected agent", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText(/incompatible transaction validation contract/).last(),
  ).toBeVisible();
  await expect(page.getByText(/Recovering automatically/)).toHaveCount(0);
  await page
    .getByRole("button", { name: "Add funds / continue setup", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Wallet replacement required" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review funding", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Open wallet controls", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Withdraw all ETH", exact: true }),
  ).toBeEnabled();
  expect(previews).toBe(0);
  await page.screenshot({
    path: `artifacts/wallet-replacement-${test.info().project.name}.png`,
    fullPage: true,
  });
});
