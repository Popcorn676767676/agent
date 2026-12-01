import { test, expect, type Page } from "@playwright/test";
import { DEFAULT_CONFIG } from "../../shared/config";
const owner = "0x0000000000000000000000000000000000000001";
const hash = "0x" + "ab".repeat(32);
const agent = {
  id: "setup-test",
  owner,
  wallet: owner,
  profile: { name: "Setup test", avatar: "lime", description: "Test" },
  config: DEFAULT_CONFIG,
  version: 1,
  status: "unfunded",
};
async function setup(
  page: Page,
  options: {
    approved?: boolean;
    paused?: boolean;
    previewError?: string;
    pending?: boolean;
    receiptError?: boolean;
    automatic?: boolean;
    newWallet?: boolean;
    smallDeposit?: boolean;
  } = {},
) {
  let approved = options.approved ?? true;
  let hasWallet = !options.newWallet;
  let automatic = options.automatic ?? false;
  let currentId = agent.id;
  const currentAgent = () => ({ ...agent, config: options.smallDeposit ? { ...DEFAULT_CONFIG, plan: "Trend Rider", orderWei: "10000000000000" } : DEFAULT_CONFIG, id: currentId, wallet: hasWallet ? owner : null });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/session"))
      return route.fulfill({ json: { owner, csrf: "test" } });
    if (path.endsWith("/health"))
      return route.fulfill({
        json: { status: "ready", walletSetupReady: true, blockers: [] },
      });
    if (path.endsWith("/wallet-status"))
      return route.fulfill({
        json: !hasWallet ? {wallet:null} : {
          wallet: owner,
          walletVersion: automatic ? 2 : 1,
          automatic,
          ownerMatches: true,
          policyApproved: approved,
          expiry: 1800000000,
          paused: options.paused ?? false,
          balance: options.smallDeposit ? "20000000000000" : "0",
          minimumBalance: options.smallDeposit ? "10110000000000000" : "11100000000000000",
          fundingShortfall: options.smallDeposit ? "10090000000000000" : "11100000000000000",
          funded: false,
          blockNumber: "100",
          market: null,
        },
      });
    if (path.endsWith("/preview")) {
      if (options.previewError)
        return route.fulfill({
          status: 400,
          json: { error: options.previewError },
        });
      return route.fulfill({
        json: {
          action: route.request().postDataJSON().action,
          from: owner,
          ...(hasWallet ? {to:owner} : {automatic:true, config:DEFAULT_CONFIG}),
          data: "0x",
          value: "0x0",
          fee: {gas:"0xa232",gasPrice:"0x189d5d0",estimatedCostWei:"714441448000",maximumCostWei:"1071682820000",expiresAt:Date.now()+90000},
          request: route.request().postDataJSON(),
        },
      });
    }
    if(path.endsWith("/automatic-version")){currentId="auto-copy";hasWallet=false;automatic=true;return route.fulfill({json:currentAgent()});}
    if(path.endsWith("/attach-wallet")){hasWallet=true;return route.fulfill({json:{wallet:owner}});}
    if (path.endsWith("/agents")) return route.fulfill({ json: [currentAgent()] });
    if (path.endsWith(`/agents/${currentId}`))
      return route.fulfill({
        json: {
          agent:currentAgent(),
          balance: "0",
          totals: {},
          decisions: [],
          positions: [],
          transactions: [],
          feeAssets: [],
        },
      });
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected test route" },
    });
  });
  await page.exposeFunction("confirmTestPolicy", () => {
    approved = true;
  });
  await page.addInitScript(
    ({ owner, hash, pending, receiptError }) => {
      (window as any).sends = 0;
      if (pending && !sessionStorage.getItem("seeded")) {
        localStorage.setItem(
          "loopi-owner-tx:setup-test",
          JSON.stringify({ action: "policy", hash }),
        );
        sessionStorage.setItem("seeded", "yes");
      }
      (window as any).ethereum = {
        request: async ({ method, params }: any) => {
          if (method === "eth_chainId") return "0x1863d";
          if (method === "eth_accounts") return [owner];
          if (method === "eth_sendTransaction") {
            (window as any).sends++;
            (window as any).lastTransaction=params[0];
            return hash;
          }
          if (method === "eth_getTransactionReceipt") {
            if (receiptError && !(window as any).recoverReceipt)
              throw new Error("Wallet RPC temporarily unavailable");
            await (window as any).confirmTestPolicy();
            return {
              transactionHash: hash,
              status: "0x1",
              blockNumber: "0xa",
              blockHash: "canonical",
            };
          }
          if (method === "eth_blockNumber") return "0x16";
          if (method === "eth_getBlockByNumber") return { hash: "canonical" };
          throw new Error("Unexpected wallet call " + method);
        },
      };
    },
    {
      owner,
      hash,
      pending: options.pending,
      receiptError: options.receiptError,
    },
  );
  await page.goto("/");
  await openSetup(page);
}
async function openSetup(page: Page) {
  await page
    .getByRole("button", { name: /My agents/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Setup test/ }).click();
  await page.getByRole("button", { name: "Wallet & permissions" }).click();
  await expect(
    page.getByRole("dialog").getByText("Confirmed wallet status"),
  ).toBeVisible();
}
test("already approved and unpaused steps survive reload, empty token is explained", async ({
  page,
}) => {
  await setup(page);
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText("Manual token permissions (legacy)", { exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: /Spending limits approved/ }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: /Wallet unpaused/ }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Check this token" }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "3. Preview token permission" }),
  ).toBeDisabled();
  await expect(
    dialog.getByText(/Funding still needed: 0.0111 ETH/),
  ).toBeVisible();
  await expect(
    dialog.getByText(/Enter the token's contract address/),
  ).toBeVisible();
  await page.reload();
  await openSetup(page);
  await expect(
    dialog.getByRole("button", { name: /Spending limits approved/ }),
  ).toBeDisabled();
  expect(await page.evaluate(() => (window as any).sends)).toBe(0);
});
test("preview errors are visible inside the open dialog", async ({ page }) => {
  await setup(page, {
    approved: false,
    paused: true,
    previewError: "RPC request failed. Retry preview.",
  });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /2. Approve spending/ }).click();
  await expect(dialog.getByRole("alert")).toContainText("RPC request failed");
  await expect(dialog.getByRole("alert")).toBeInViewport();
});
test("policy confirmation updates step two without reopening setup or resending", async ({
  page,
}) => {
  await setup(page, { approved: false, paused: true });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /2. Approve spending/ }).click();
  await dialog.getByRole("button", { name: /Continue in wallet/ }).click();
  await expect(
    dialog.getByRole("status").filter({ hasText: "Spending limits confirmed" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /Spending limits approved/ }),
  ).toBeDisabled();
  expect(await page.evaluate(() => (window as any).sends)).toBe(1);
  expect(await page.evaluate(() => (window as any).lastTransaction)).toMatchObject({gas:"0xa232",gasPrice:"0x189d5d0"});
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Transaction confirmed" }),
  ).toBeVisible();
  await expect(page.getByText(/Confirmation is pending/)).toHaveCount(0);
});

test("failed receipt reads preserve the submitted hash across reload and recover without sending", async ({
  page,
}) => {
  await setup(page, { approved: false, paused: true, receiptError: true });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /2. Approve spending/ }).click();
  await dialog.getByRole("button", { name: /Continue in wallet/ }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "temporarily unavailable",
  );
  await expect(
    dialog.getByRole("button", { name: "Check confirmation", exact: true }),
  ).toBeEnabled();
  await page.reload();
  await openSetup(page);
  await page.evaluate(() => {
    (window as any).recoverReceipt = true;
  });
  await dialog
    .getByRole("button", { name: "Check confirmation", exact: true })
    .click();
  await expect(
    dialog.getByRole("status").filter({ hasText: "Spending limits confirmed" }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).sends)).toBe(0);
  expect(
    await page.evaluate(() =>
      localStorage.getItem("loopi-owner-tx:setup-test"),
    ),
  ).toBeNull();
});
test("automatic setup needs no token address and previews scope before a single wallet creation", async ({page})=>{
 await setup(page,{automatic:true,newWallet:true,approved:false});
 const dialog=page.getByRole("dialog");
 await expect(dialog.getByText("Automatic token discovery",{exact:true})).toBeVisible();
 await expect(dialog.getByLabel("Permitted token address")).toHaveCount(0);
 await dialog.getByRole("button",{name:"1. Create automatic wallet & approve limits"}).click();
 await expect(dialog.getByText("Automatic trading permission · 7 days",{exact:true})).toBeVisible();
 await expect(dialog.getByText(/Positions: 3 · Slippage: 1%/)).toBeVisible();
 expect(await page.evaluate(()=>(window as any).sends)).toBe(0);
 await dialog.getByRole("button",{name:/Continue in wallet/}).click();
 await expect(dialog.getByText(/Discovery permission is enabled/)).toBeVisible();
 expect(await page.evaluate(()=>(window as any).sends)).toBe(1);
 expect(await page.evaluate(()=>(window as any).lastTransaction.to)).toBeUndefined();
 await expect(dialog.getByRole("button",{name:"3. Activate agent"})).toBeDisabled();
 await expect(dialog.getByRole("button",{name:"2. Preview funding"})).toBeEnabled();
});
test("legacy wallet can create an automatic version without sending funds or permissions",async({page})=>{
 await setup(page);
 const dialog=page.getByRole("dialog");
 await expect(dialog.getByLabel("Permitted token address")).not.toBeVisible();
 await dialog.getByRole("button",{name:"Create automatic version"}).click();
 await expect(dialog.getByRole("button",{name:"1. Create automatic wallet & approve limits"})).toBeEnabled();
 await expect(dialog.getByLabel("Permitted token address")).toHaveCount(0);
 expect(await page.evaluate(()=>(window as any).sends)).toBe(0);
});

test("small confirmed deposits explain reserve shortfall beside activation without sending funds", async ({ page }) => {
  await setup(page, { automatic: true, smallDeposit: true });
  const dialog = page.getByRole("dialog");
  const funding = dialog.getByRole("status", { name: "Funding required" });
  await expect(funding).toContainText("Confirmed balance: 0.00002 ETH");
  await expect(funding).toContainText("protected reserve 0.01 ETH");
  await expect(funding).toContainText("Still needed: 0.01009 ETH");
  await expect(dialog.getByRole("status", { name: "Activation requirements" })).toContainText("Launch is locked: add 0.01009 ETH");
  await funding.getByRole("button", { name: /Use missing amount/ }).click();
  await expect(dialog.getByLabel("Amount (ETH; token withdrawals use integer base units)", { exact: true })).toHaveValue("0.01009");
  expect(await page.evaluate(() => (window as any).sends)).toBe(0);
  await expect(dialog.getByRole("button", { name: "3. Activate agent" })).toBeDisabled();
});
