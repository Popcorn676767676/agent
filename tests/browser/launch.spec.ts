import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { keccak256, toHex } from "viem";
import { LAUNCH_OWNER } from "../../shared/verification-policy";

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
  const bundle = JSON.parse(
    await readFile("public/launch/owner-launch.json", "utf8"),
  );
  const runtime = "0x6001600055";
  for (const contract of Object.values(bundle.upstream) as any[])
    contract.runtimeCodeHash = keccak256(runtime);
  for (const request of bundle.requests)
    request.expectedRuntimeCodeHash = keccak256(runtime);
  delete bundle.bundleId;
  bundle.bundleId = keccak256(toHex(JSON.stringify(bundle)));
  await page.route("**/launch/owner-launch.json", (route) =>
    route.fulfill({ json: bundle }),
  );
  await page.addInitScript(
    ({ bundle, runtime }) => {
      (window as any).submitted = 0;
      (window as any).ethereum = {
        request: async ({ method, params }: any) => {
          if (method === "eth_accounts" || method === "eth_requestAccounts")
            return [bundle.owner];
          if (method === "eth_chainId") return "0x1237";
          if (method === "eth_blockNumber") return "0x100";
          if (method === "eth_getCode")
            return Object.values(bundle.upstream).some(
              (x: any) => x.address === params[0],
            )
              ? runtime
              : "0x";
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
    "Three contracts",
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
