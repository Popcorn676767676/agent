import { test, expect } from "@playwright/test";
import { DEFAULT_CONFIG } from "../../shared/config";
test("local preview walks through explicit approvals and explains a service outage", async ({
  page,
}) => {
  await page.goto("/setup-preview");
  await expect(page.getByText(/All actions here are simulated/)).toBeVisible();
  await page
    .getByRole("button", { name: "Create agent wallet", exact: true })
    .click();
  await page.getByRole("button", { name: "Simulate confirmation" }).click();
  await expect(page.getByText("Amount to add", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Review funding" }).click();
  await page.getByRole("button", { name: "Simulate confirmation" }).click();
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Agent is running" }),
  ).toBeVisible();
  await page.getByText("Explore interface states").click();
  await page.getByRole("button", { name: "Data unavailable" }).click();
  await expect(page.getByText(/The service is catching up/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start agent", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/simple-setup-${test.info().project.name}.png`,
    fullPage: true,
  });
});
test("real setup previews exact funding shortfall and does not send a transaction", async ({
  page,
}) => {
  const a = {
    id: "simple",
    owner: "0x" + "11".repeat(20),
    wallet: "0x" + "22".repeat(20),
    version: 6,
    status: "unfunded",
    config: DEFAULT_CONFIG,
    profile: { name: "Simple test", avatar: "lime", description: "Test" },
  };
  let previewBody: any;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let json: any = {};
    if (path.endsWith("/session")) json = { owner: a.owner, csrf: "test" };
    else if (path.endsWith("/health"))
      json = { status: "ready", walletSetupReady: true };
    else if (path.endsWith("/wallet-status"))
      json = {
        wallet: a.wallet,
        walletVersion: 4,
        policyApproved: true,
        paused: false,
        funded: false,
        balance: "20000000000000",
        fundingShortfall: "10000000000000",
        minimumBalance: "30000000000000",
      };
    else if (path.endsWith("/preview")) {
      previewBody = route.request().postDataJSON();
      json = {
        action: "fund",
        value: "0x9184e72a000",
        to: a.wallet,
        from: a.owner,
        notice: "Test preview",
      };
    } else if (path.endsWith("/agents")) json = [a];
    else if (path.endsWith("/agents/simple"))
      json = {
        agent: a,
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
    .getByRole("button", { name: /My agents/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Simple test/ }).click();
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Fund your trading balance" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Withdraw to owner" }),
  ).not.toBeVisible();
  await expect(page.getByText("Funds and advanced controls")).toHaveCount(0);
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page
    .getByRole("button", { name: "Manage wallet", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Withdraw all ETH", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Back to agent setup", exact: true })
    .click();
  await page.getByRole("button", { name: "Review funding" }).click();
  expect(previewBody).toEqual({ action: "fund", amount: "10000000000000" });
  await expect(
    page.getByRole("button", { name: /Continue in wallet/ }),
  ).toBeVisible();
});

test("small budget corrections require consent and the editor exposes only essential numbers", async ({
  page,
}) => {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    await route.fulfill({
      json: path.endsWith("/session")
        ? { owner: null, csrf: "test" }
        : path.endsWith("/agents")
          ? []
          : {},
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();
  await page.getByRole("radio", { name: /Momentum/ }).click();
  await page.getByLabel("Total budget (HYPE)", { exact: true }).fill("0.0002");
  await page
    .getByLabel("Amount per purchase (HYPE)", { exact: true })
    .fill("0.00001");
  await expect(
    page.getByLabel("Transactions per day (buys + sells)", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Minimum market liquidity (HYPE)", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Advanced settings and protection")).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Review my agent" }).click();
  await expect(
    page.getByText("These settings need to match your budget"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect to save" }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Apply suggested corrections" })
    .click();
  await expect(
    page.getByText("These settings need to match your budget"),
  ).toHaveCount(0);
  await expect(page.getByText(/Daily spending cap: 0.0002 HYPE/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/budget-review-${test.info().project.name}.png`,
    fullPage: true,
  });
});

test("an existing incompatible draft can be repaired without sending a transaction", async ({
  page,
}) => {
  const a = {
    id: "repair",
    owner: "0x" + "11".repeat(20),
    wallet: null,
    status: "draft",
    version: 1,
    config: {
      ...DEFAULT_CONFIG,
      budgetWei: "200000000000000",
      orderWei: "10000000000000",
    },
    profile: { name: "Repair draft", avatar: "lime", description: "" },
  };
  let saves = 0,
    previews = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let json: any = {};
    if (path.endsWith("/session")) json = { owner: a.owner, csrf: "test" };
    else if (path.endsWith("/health"))
      json = { walletSetupReady: true, status: "ready" };
    else if (path.endsWith("/agents")) json = [a];
    else if (path.endsWith("/preview")) {
      previews++;
    } else if (path.endsWith("/agents/repair")) {
      if (route.request().method() === "PUT") {
        saves++;
        const body = route.request().postDataJSON();
        expect(body.version).toBe(1);
        expect(body.config.maxDailySpendWei).toBe("200000000000000");
        a.config = body.config;
        a.version++;
        json = a;
      } else
        json = {
          agent: a,
          balance: "0",
          totals: { gas: "0", realized: "0" },
          positions: [],
          transactions: [],
          decisions: [],
        };
    }
    await route.fulfill({ json });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: /My agents/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Repair draft/ }).click();
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page
    .getByRole("button", { name: "Review suggested corrections" })
    .click();
  expect(saves).toBe(0);
  await page
    .getByRole("button", { name: "Apply suggested corrections" })
    .click();
  expect(saves).toBe(0);
  await page.locator('dialog input[type="checkbox"]').check();
  await page.getByRole("button", { name: "Save agent settings" }).click();
  await expect(
    page.getByRole("button", { name: "Create agent wallet", exact: true }),
  ).toBeEnabled();
  expect(saves).toBe(1);
  expect(previews).toBe(0);
});

test("slow wallet status stays unknown without legacy controls or overlapping requests", async ({
  page,
}) => {
  const a = {
    id: "slow",
    owner: "0x" + "11".repeat(20),
    wallet: "0x" + "22".repeat(20),
    status: "unfunded",
    version: 1,
    config: DEFAULT_CONFIG,
    profile: { name: "Slow wallet", avatar: "lime", description: "" },
  };
  let requests = 0;
  let paused = false;
  let previewAction = "";
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let json: any = {};
    if (path.endsWith("/session")) json = { owner: a.owner, csrf: "test" };
    else if (path.endsWith("/health"))
      json = { status: "ready", walletSetupReady: true };
    else if (path.endsWith("/agents")) json = [a];
    else if (path.endsWith("/wallet-status")) {
      requests++;
      await gate;
      json = {
        wallet: a.wallet,
        walletVersion: 4,
        paused,
        policyApproved: true,
        funded: true,
        balance: "1000000000000000",
      };
    } else if (path.endsWith("/preview")) {
      previewAction = route.request().postDataJSON().action;
      json = {
        action: previewAction,
        value: "0x0",
        to: a.wallet,
        from: a.owner,
      };
    } else if (path.endsWith("/agents/slow"))
      json = {
        agent: a,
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
    .getByRole("button", { name: /My agents/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Slow wallet/ }).click();
  await page
    .getByRole("button", { name: "Manage wallet", exact: true })
    .click();
  await expect(page.getByText("Checking wallet status…")).toBeVisible();
  await expect(
    page.getByText(/legacy wallet|Manual token permissions|Launch is locked/),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Unpause wallet", exact: true }),
  ).toHaveCount(0);
  await page.waitForTimeout(16000);
  expect(requests).toBe(1);
  release();
  await expect(
    page.getByText("Wallet is ready · already unpaused"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Pause wallet", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Unpause wallet", exact: true }),
  ).toHaveCount(0);
  paused = true;
  await page
    .getByRole("button", { name: "Refresh status", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Unpause wallet", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Unpause wallet", exact: true })
    .click();
  expect(previewAction).toBe("resume-wallet");
  await expect(
    page.getByRole("button", { name: /Continue in wallet/ }),
  ).toBeVisible();
});
