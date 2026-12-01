import { test, expect } from "@playwright/test";
import { DEFAULT_CONFIG } from "../../shared/config";

for (const mode of ["withdraw-all", "pause-only", "gas-only", "expired-fee"])
  test("wallet action returns to management: " + mode, async ({ page }) => {
    const owner = "0x" + "11".repeat(20),
      wallet = "0x" + "22".repeat(20);
    const a = {
      id: "withdraw",
      owner,
      wallet,
      status: "active",
      version: 1,
      config: DEFAULT_CONFIG,
      profile: { name: "Withdraw test", avatar: "lime", description: "" },
    };
    let paused = false,
      balance = mode === "gas-only" ? "0" : "1200000000000000",
      gasDeposit = mode === "gas-only" ? "100000000000000" : "0",
      nextAction = "",
      sends = 0;
    const previewBodies: any[] = [];
    await page.exposeFunction("fakeSend", (transaction: any) => {
      expect(transaction.gas).toBe("0xa232");
      expect(transaction.gasPrice).toBe("0x189d5d0");
      sends++;
      if (nextAction === "pause-wallet") paused = true;
      else if (nextAction === "withdraw") {
        balance = "0";
        gasDeposit = "0";
      }
      return "0x" + "ab".repeat(32);
    });
    await page.addInitScript(
      ({ owner }) => {
        (window as any).ethereum = {
          on() {},
          removeListener() {},
          async request({ method, params }: any) {
            if (method === "eth_chainId") return "0x1863d";
            if (method === "eth_accounts") return [owner];
            if (method === "eth_sendTransaction")
              return (window as any).fakeSend(params[0]);
            if (method === "eth_getTransactionReceipt")
              return {
                transactionHash: params[0],
                status: "0x1",
                blockNumber: "0x1",
                blockHash: "0xabc",
              };
            if (method === "eth_blockNumber") return "0x20";
            if (method === "eth_getBlockByNumber") return { hash: "0xabc" };
            throw new Error(method);
          },
        };
      },
      { owner },
    );
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let json: any = {};
      if (path.endsWith("/session")) json = { owner, csrf: "test" };
      else if (path.endsWith("/health"))
        json = { status: "ready", walletSetupReady: true };
      else if (path.endsWith("/agents")) json = [a];
      else if (path.endsWith("/wallet-status"))
        json = {
          wallet,
          paused,
          walletVersion: mode === "gas-only" ? 3 : 2,
          gasDeposit,
          withdrawableETH: (BigInt(balance) + BigInt(gasDeposit)).toString(),
          policyApproved: true,
          funded: true,
          balance,
        };
      else if (path.endsWith("/action")) {
        expect(route.request().postDataJSON().action).toBe("pause");
        a.status = "paused";
      } else if (path.endsWith("/preview")) {
        const b = route.request().postDataJSON();
        previewBodies.push(b);
        nextAction = b.action;
        json = {
          action: b.action,
          from: owner,
          to: wallet,
          data: "0x",
          value: "0x0",
          fee: {
            gas: "0xa232",
            gasPrice: "0x189d5d0",
            estimatedCostWei: "714441448000",
            maximumCostWei: "1071682820000",
            expiresAt: Date.now() + (mode === "expired-fee" ? -1 : 90000),
          },
          request: b,
          recipient: owner,
          ...(b.action === "withdraw"
            ? {
                withdrawalAmount: (
                  BigInt(balance) + BigInt(gasDeposit)
                ).toString(),
              }
            : {}),
        };
      } else if (path.endsWith("/agents/withdraw"))
        json = {
          agent: a,
          balance,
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
    await page.getByRole("button", { name: /Withdraw test/ }).click();
    await page
      .getByRole("button", { name: "Manage wallet", exact: true })
      .click();
    await page
      .getByRole("button", {
        name: mode !== "pause-only" ? "Withdraw all ETH" : "Pause wallet",
        exact: true,
      })
      .click();
    if (mode !== "pause-only") await expect.poll(() => a.status).toBe("paused");
    expect(sends).toBe(0);
    await expect
      .poll(() => previewBodies)
      .toEqual([{ action: "pause-wallet" }]);
    await page.getByRole("button", { name: /Continue in wallet/ }).click();
    if (mode === "expired-fee") {
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
        "Fee estimate expired",
      );
      expect(sends).toBe(0);
      await expect(page.getByText(/Estimated network fee:/)).toBeVisible();
      return;
    }
    if (mode === "pause-only") {
      await expect(
        page.getByText("Wallet pause confirmed.", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Manage wallet", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Unpause wallet", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", {
          name: "Add funds / continue setup",
          exact: true,
        }),
      ).toHaveCount(0);
      expect(sends).toBe(1);
      return;
    }
    await expect(
      page.getByText("Amount returned", { exact: true }),
    ).toBeVisible();
    expect(previewBodies[1]).toEqual({ action: "withdraw", withdrawAll: true });
    expect(sends).toBe(1);
    await page.getByRole("button", { name: /Continue in wallet/ }).click();
    await expect(
      page.getByText("Withdrawal confirmed.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Manage wallet", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Add funds / continue setup",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Unpause wallet", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Done", exact: true }),
    ).toBeVisible();
    expect(sends).toBe(2);
  });
