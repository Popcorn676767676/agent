import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { getContractAddress, keccak256, toHex } from "viem";
import { ELYSIUM_LAUNCH_OWNER } from "../../shared/verification-policy";
import { ELYSIUM_CHAIN_ID, ELYSIUM_CHAIN_HEX } from "../../shared/network";

test("confirmed Elysium deployments are shown without a wallet", async ({ page }) => {
  const verifiedDeployments = JSON.parse(await readFile("config/elysium-deployments.json", "utf8"));
  const packageRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/elysium-owner-launch.json")) packageRequests.push(request.url());
  });
  await page.route("**/api/platform", (route) => route.fulfill({
    json: { verifiedDeployments, executionEnabled: false, blocker: "Trading is awaiting execution setup." },
  }));
  await page.goto("/launch");
  await expect(page.getByRole("heading", { name: "Both contracts verified" })).toBeVisible();
  for (const contract of verifiedDeployments.contracts) {
    await expect(page.getByRole("link", { name: contract.address })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: /connect deployment wallet|sign deployment/i })).toHaveCount(0);
  await expect(page.getByText("Trading is awaiting execution setup.")).toBeVisible();
  expect(packageRequests).toEqual([]);
});

test("platform setup never requests shared gas funding", async ({ page }) => {
  await page.route("**/api/platform", (route) =>
    route.fulfill({
      json: { gasPayment: "agent-deposit", sharedReserveRequired: false },
    }),
  );
  await page.addInitScript(() => {
    (window as any).ethereum = {
      request() {
        throw new Error("No wallet request is allowed");
      },
    };
  });
  await page.goto("/launch");
  await expect(
    page.getByRole("heading", { name: "Agent-funded network fees" }),
  ).toBeVisible();
  await expect(
    page.getByText("There is no shared reserve to fund.", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /Confirm funding|Review reserve funding/,
    }),
  ).toHaveCount(0);
});

test("deployment page previews one step, preserves pending state and never auto-signs", async ({
  page,
}) => {
  const runtime = "0x6001600055";
  const payload = {
    owner: ELYSIUM_LAUNCH_OWNER,
    chainId: ELYSIUM_CHAIN_ID,
    readyToSign: true,
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    notice: "Test only",
    maximumGasCostWei: "1000000",
    upstream: {},
    requests: ["MontraExecution", "AgentWalletFactory"].map((name, nonce) => ({
      name,
      predictedAddress: getContractAddress({ from: ELYSIUM_LAUNCH_OWNER, nonce: BigInt(nonce) }),
      calldataHash: keccak256("0x6000"),
      expectedRuntimeCodeHash: keccak256(runtime),
      transaction: {
        from: ELYSIUM_LAUNCH_OWNER,
        chainId: ELYSIUM_CHAIN_HEX,
        nonce: toHex(nonce),
        data: "0x6000",
        value: "0x0",
        gas: "0x100",
        gasPrice: "0x2",
      },
    })),
  };
  const bundle = { ...payload, bundleId: keccak256(toHex(JSON.stringify(payload))) };
  await page.route("**/api/platform", (route) => route.fulfill({
    json: { verifiedDeployments: null, executionEnabled: false },
  }));
  await page.route("**/launch/elysium-owner-launch.json", (route) =>
    route.fulfill({ json: bundle }),
  );
  await page.addInitScript(
    ({ bundle, runtime }) => {
      (window as any).submitted = 0;
      (window as any).ethereum = {
        request: async ({ method }: any) => {
          if (method === "eth_accounts" || method === "eth_requestAccounts")
            return [bundle.owner];
          if (method === "eth_chainId") return bundle.requests[0].transaction.chainId;
          if (method === "eth_blockNumber") return "0x100";
          if (method === "eth_getCode") return "0x";
          if (method === "eth_getTransactionCount")
            return bundle.requests[0].transaction.nonce;
          if (method === "eth_call") return runtime;
          if (method === "eth_estimateGas") return "0x100000";
          if (method === "eth_gasPrice") return "0x100";
          if (method === "eth_getBalance") return "0x10000000000000";
          if (method === "eth_sendTransaction") {
            (window as any).submitted++;
            return `0x${"ab".repeat(32)}`;
          }
          throw new Error(method);
        },
      };
    },
    { bundle, runtime },
  );
  await page.goto("/launch");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Two contracts",
  );
  await page.getByRole("button", { name: "Connect deployment wallet" }).click();
  await page.getByRole("checkbox").check();
  await expect(
    page.getByRole("button", { name: "Check deployment 2", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Check deployment 1", exact: true })
    .click();
  await expect(page.getByText("Maximum estimated fee:")).toBeVisible();
  expect(await page.evaluate(() => (window as any).submitted)).toBe(0);
  await page
    .getByRole("button", { name: "Review & sign deployment 1 in wallet" })
    .click();
  await expect(page.getByText("Submitted:")).toBeVisible();
  expect(await page.evaluate(() => (window as any).submitted)).toBe(1);
  await page.reload();
  await page.getByRole("button", { name: "Connect deployment wallet" }).click();
  await expect(page.getByText("Submitted:")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Check deployment 1", exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/launch-${test.info().project.name}.png`,
    fullPage: true,
  });
});
