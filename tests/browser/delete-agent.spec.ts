import { test, expect } from "@playwright/test";
import { DEFAULT_CONFIG } from "../../shared/config";

for (const fail of [false, true])
  test(`delete agent preserves wallet access, failure=${fail}`, async ({
    page,
  }) => {
    const agent = {
      id: "delete-test",
      owner: "0x" + "11".repeat(20),
      wallet: "0x" + "22".repeat(20),
      status: "active",
      version: 1,
      config: DEFAULT_CONFIG,
      profile: { name: "Delete test", avatar: "lime", description: "" },
    };
    const actions: string[] = [];
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let json: any = {};
      if (path.endsWith("/session"))
        json = { owner: agent.owner, csrf: "test" };
      else if (path.endsWith("/health"))
        json = { status: "ready", walletSetupReady: true };
      else if (path.endsWith("/agents")) json = [agent];
      else if (path.endsWith("/action")) {
        const action = route.request().postDataJSON().action;
        actions.push(action);
        if (fail && action === "archive")
          return route.fulfill({
            status: 409,
            json: { error: "Deletion unavailable" },
          });
        agent.status = action === "pause" ? "paused" : "archived";
      } else if (path.endsWith("/wallet-status"))
        json = {
          wallet: agent.wallet,
          walletVersion: 2,
          balance: "1000000000000000",
          paused: true,
        };
      else if (path.endsWith("/delete-test"))
        json = {
          agent,
          decisions: [],
          positions: [],
          transactions: [],
          totals: {},
          balance: "1000000000000000",
          feeAssets: [],
        };
      await route.fulfill({ json });
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: /My agents/ })
      .first()
      .click();
    await page.getByRole("button", { name: /Delete test/ }).click();
    await page
      .getByRole("button", { name: "Delete agent", exact: true })
      .click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(actions).toEqual([]);
    await page
      .getByRole("button", { name: "Delete agent", exact: true })
      .click();
    await page.getByRole("button", { name: "Confirm deletion" }).click();
    await expect.poll(() => actions).toEqual(["pause", "archive"]);
    if (fail) {
      await expect(
        page.getByText("Deletion unavailable", { exact: true }),
      ).toBeVisible();
      expect(agent.status).toBe("paused");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    }
    await page.reload();
    await page
      .getByRole("button", { name: /My agents/ })
      .first()
      .click();
    if (!fail) {
      await expect(
        page.getByRole("button", { name: /Delete test/ }),
      ).toHaveCount(0);
      await page
        .getByRole("button", { name: "Deleted agents (1)", exact: true })
        .click();
    }
    await page.getByRole("button", { name: /Delete test/ }).click();
    await page
      .getByRole("button", { name: "Manage wallet", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Withdraw all ETH", exact: true }),
    ).toBeEnabled();
  });
