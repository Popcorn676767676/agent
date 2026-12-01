import { test, expect } from "@playwright/test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
for (const unknownNetwork of [false, true]) {
  test(`connect switches ${unknownNetwork ? "a newly added" : "an existing"} network and authenticates after chainChanged`, async ({
    page,
  }) => {
    const account = privateKeyToAccount(generatePrivateKey());
    const methods: string[] = [];
    let chain = "0x1",
      known = !unknownNetwork;
    await page.exposeFunction(
      "switchingWallet",
      async ({ method, params }: any) => {
        methods.push(method);
        if (method === "eth_chainId") return chain;
        if (method === "eth_requestAccounts" || method === "eth_accounts")
          return [account.address];
        if (method === "wallet_addEthereumChain") {
          expect(params[0].chainId).toBe("0x1863d");
          expect(params[0].rpcUrls).toEqual([
            "https://rpc.elysium.kinetiq.xyz",
          ]);
          known = true;
          return null;
        }
        if (method === "wallet_switchEthereumChain") {
          if (!known) return { missingNetwork: true };
          chain = "0x1863d";
          return null;
        }
        if (method === "personal_sign") {
          expect(chain).toBe("0x1863d");
          return account.signMessage({ message: { raw: params[0] } });
        }
        throw new Error("Unexpected financial request");
      },
    );
    await page.addInitScript(() => {
      const listeners: Record<string, () => void> = {};
      (window as any).ethereum = {
        on: (event: string, cb: () => void) => {
          listeners[event] = cb;
        },
        removeListener: (event: string) => {
          delete listeners[event];
        },
        request: async (args: any) => {
          const result = await (window as any).switchingWallet(args);
          if (result?.missingNetwork) throw { code: 4902 };
          if (args.method === "wallet_switchEthereumChain")
            listeners.chainChanged?.();
          return result;
        },
      };
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Connect wallet", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Wallet authenticated",
    );
    expect(methods.filter((m) => m === "wallet_addEthereumChain")).toHaveLength(
      unknownNetwork ? 1 : 0,
    );
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Connect wallet", exact: true }),
    ).toHaveCount(0);
  });
}
test("reference studio, responsive layout and keyboard review cancellation", async ({
  page,
}, info) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Set the rules.*Let them run/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Build an agent", exact: true }).click();
  await expect(page.getByRole("radio")).toHaveCount(5);
  await page.getByRole("radio", { name: /Momentum/ }).click();
  await expect(
    page.getByRole("radio", { name: /Momentum/ }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Review my agent" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.screenshot({
    path: `test-results/review-${info.project.name}.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/studio-${info.project.name}.png`,
    fullPage: true,
  });
});
test("wallet missing, rejection and wrong network surface useful errors", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "No browser wallet found",
  );
  await page.evaluate(() => {
    (window as any).ethereum = {
      request: async () => {
        throw new Error("User rejected the request");
      },
    };
  });
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("User rejected");
  await page.evaluate(() => {
    (window as any).ethereum = {
      request: async ({ method }: any) =>
        method === "eth_chainId"
          ? "0x1"
          : ["0x0000000000000000000000000000000000000001"],
    };
  });
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Wrong network");
});
test("signed authentication, creation, editing, empty activity and blocked activation", async ({
  page,
}, info) => {
  const account = privateKeyToAccount(generatePrivateKey());
  let connected = true;
  await page.exposeFunction("testWallet", async ({ method, params }: any) => {
    if (method === "eth_chainId") return "0x1863d";
    if (method === "eth_requestAccounts" || method === "eth_accounts")
      return connected ? [account.address] : [];
    if (method === "personal_sign")
      return account.signMessage({ message: { raw: params[0] } });
    throw new Error("Financial signing is prohibited in browser tests");
  });
  await page.addInitScript(() => {
    const callbacks: Record<string, () => void> = {};
    (window as any).ethereum = {
      request: (a: any) => (window as any).testWallet(a),
      on: (e: string, cb: () => void) => (callbacks[e] = cb),
      removeListener: () => {},
    };
    (window as any).testDisconnect = () => callbacks.accountsChanged?.();
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("Wallet authenticated");
  await page.getByRole("button", { name: "Build an agent", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Agent name" })
    .fill("Browser verification agent");
  await page.getByRole("button", { name: "Review my agent" }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Save agent settings" }).dblclick();
  await expect(
    page.getByRole("heading", { name: "Browser verification agent" }),
  ).toBeVisible();
  await expect(
    page.getByText("No transactions have been submitted."),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog").getByText("Montra execution on Elysium requires verified agent-wallet and execution contracts."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Create agent wallet/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit settings" }).click();
  await page
    .getByRole("textbox", { name: "Agent name" })
    .fill("Edited verification agent");
  await page.getByRole("button", { name: "Review my agent" }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Save agent settings" }).click();
  await expect(
    page.getByRole("heading", { name: "Edited verification agent" }),
  ).toBeVisible();
  await expect(page.getByText("Version 2", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Manage wallet", exact: true })
    .click();
  await page.screenshot({
    path: `test-results/wallet-${info.project.name}.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: `test-results/detail-${info.project.name}.png`,
    fullPage: true,
  });
  connected = false;
  await page.evaluate(() => (window as any).testDisconnect());
  await expect(
    page.getByRole("button", { name: "Connect wallet", exact: true }),
  ).toBeVisible();
});
test("the landing decision demo updates without sending a wallet request", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "See it in action", exact: true }).click();
  await expect(page.getByText("ILLUSTRATIVE DECISION · NO LIVE TRADES")).toBeVisible();
  await page.getByRole("switch", { name: "Strategy signal matches" }).click();
  await expect(
    page.getByRole("heading", { name: "Ready for the next checks" }),
  ).toBeVisible();
});
