import assert from "node:assert/strict";
import { chromium, devices } from "@playwright/test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const origin = "https://loopi-studio.loopi-agent-studio.workers.dev";
const browser = await chromium.launch();
try {
  for (const device of ["Desktop Chrome", "iPhone 13"]) {
    const context = await browser.newContext({ ...devices[device] });
    try {
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error("Page error:", error.message));
      page.on("requestfailed", (request) => console.error("Request failed:", new URL(request.url()).pathname, request.failure()?.errorText));
      page.on("response", (response) => { if (response.url().includes("/api/") && response.status() >= 400) console.error("API error:", new URL(response.url()).pathname, response.status()); });
      const account = privateKeyToAccount(generatePrivateKey());
      await page.exposeFunction("testWallet", async ({ method, params }: any) => {
        if (method === "eth_chainId") return "0x1237";
        if (["eth_accounts", "eth_requestAccounts"].includes(method)) return [account.address];
        if (method === "personal_sign") return account.signMessage({ message: { raw: params[0] } });
        throw new Error("Financial signing is prohibited");
      });
      await page.addInitScript("window.ethereum = { request: (args) => window.testWallet(args) };");
      await page.goto(origin);
      await page.getByText("Wallet sign-in and cloud saving are available.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
      try {
        await page.getByText("Wallet authenticated. No trading permissions were granted.", { exact: true }).waitFor();
      } catch (error) {
        console.error("Visible alerts:", await page.getByRole("alert").allTextContents());
        await page.screenshot({ path: "test-results/public-login-failure.png", fullPage: true });
        throw error;
      }
      await page.reload();
      const short = account.address.toLowerCase().slice(0, 6) + "…" + account.address.toLowerCase().slice(-4);
      await page.getByRole("button", { name: short, exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: `test-results/public-${device.replaceAll(" ", "-")}.png`, fullPage: true });
      const session = await (await context.request.get(origin + "/api/session")).json();
      const logout = await context.request.post(origin + "/api/auth/logout", { headers: { origin, "x-csrf-token": session.csrf }, data: {} });
      assert.equal(logout.status(), 200);
      console.log(`${device}: public page, signature login, secure cookie after reload, responsive width and logout passed`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
