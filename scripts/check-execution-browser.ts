import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, devices } from "@playwright/test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const origin = "https://loopi.loopi-agent-studio.workers.dev";
await mkdir("test-results", { recursive: true });
const browser = await chromium.launch();
const checks: string[] = [];
try {
  for (const device of ["Desktop Chrome", "iPhone 13"]) {
    const context = await browser.newContext({ ...devices[device] });
    let createdAgentId = "";
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", () => errors.push("page error"));
      const account = privateKeyToAccount(generatePrivateKey());
      await page.exposeFunction(
        "testWallet",
        async ({ method, params }: any) => {
          if (method === "eth_chainId") return "0x1237";
          if (["eth_accounts", "eth_requestAccounts"].includes(method))
            return [account.address];
          if (method === "personal_sign")
            return account.signMessage({ message: { raw: params[0] } });
          throw new Error("Financial signing is prohibited");
        },
      );
      await page.addInitScript(
        "window.ethereum = { request: (args) => window.testWallet(args) };",
      );
      await page.goto("https://loopi-studio.loopi-agent-studio.workers.dev");
      await page.waitForURL(origin + "/");
      await page
        .getByRole("button", { name: "Connect wallet", exact: true })
        .click();
      await page
        .getByText(
          "Wallet authenticated. No trading permissions were granted.",
          { exact: true },
        )
        .waitFor();
      await page.getByRole("textbox", { name: "Agent name" }).fill("Release verification agent");
      await page.getByRole("button", { name: "Review my agent" }).click();
      await page.getByRole("checkbox").check();
      const createdResponse = page.waitForResponse((response) =>
        response.url() === origin + "/api/agents" && response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Save agent settings" }).click();
      const created = await createdResponse;
      assert.equal(created.status(), 201);
      createdAgentId = (await created.json()).id;
      await page.getByText("No transactions have been submitted.").waitFor();
      await page.getByRole("heading", { name: "Release verification agent" }).waitFor();
      const saved = await (await context.request.get(origin + "/api/agents")).json();
      assert.equal(saved.length, 1);
      createdAgentId = saved[0].id;
      assert.equal(saved[0].wallet, null);
      await page.getByRole("button", { name: "Set up wallet", exact: true }).click();
      await page.getByText("Wallet setup is not available yet.").waitFor();
      assert.equal(await page.getByRole("button", { name: /Preview wallet creation/ }).isDisabled(), true);
      await page.screenshot({ path: `test-results/execution-wallet-${device.replaceAll(" ", "-")}.png`, fullPage: true });
      await page.keyboard.press("Escape");
      await page.reload();
      const address = account.address.toLowerCase();
      await page
        .getByRole("button", {
          name: address.slice(0, 6) + "…" + address.slice(-4),
          exact: true,
        })
        .waitFor();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      assert.equal(errors.length, 0);
      await page.screenshot({
        path: `test-results/execution-${device.replaceAll(" ", "-")}.png`,
        fullPage: true,
      });
      const session = await (
        await context.request.get(origin + "/api/session")
      ).json();
      const archived = await context.request.post(origin + `/api/agents/${createdAgentId}/action`, {
        headers: { origin, "x-csrf-token": session.csrf },
        data: { action: "archive" },
      });
      assert.equal(archived.status(), 200);
      createdAgentId = "";
      const logout = await context.request.post(origin + "/api/auth/logout", {
        headers: { origin, "x-csrf-token": session.csrf },
        data: {},
      });
      assert.equal(logout.status(), 200);
      checks.push(
        `${device}: old-site handoff, wallet login, one saved agent, wallet prerequisites, reload, responsive width, no JS errors, logout`,
      );
    } finally {
      if (createdAgentId) {
        const session = await (await context.request.get(origin + "/api/session")).json();
        await context.request.post(origin + `/api/agents/${createdAgentId}/action`, {
          headers: { origin, "x-csrf-token": session.csrf },
          data: { action: "archive" },
        });
        await context.request.post(origin + "/api/auth/logout", {
          headers: { origin, "x-csrf-token": session.csrf }, data: {},
        });
      }
      await context.close();
    }
  }
  const report = {
    observedAt: new Date().toISOString(),
    origin,
    passed: true,
    checks,
  };
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/execution-browser.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
