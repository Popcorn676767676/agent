import { test, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { studioApi, type StudioDatabase } from "../../cloudflare/studio-api";

test("real D1 backend supports wallet login, cloud saving and reload", async ({
  page,
}, info) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response('ok') } }",
      compatibilityDate: "2026-10-18",
      d1Databases: ["DB"],
    }),
  );
  try {
    const db = (await mf.getD1Database("DB")) as unknown as StudioDatabase;
    const schema = await readFile("cloudflare/d1/0001_studio.sql", "utf8");
    await db.batch(
      schema
        .trim()
        .split(/;\s*(?=CREATE)/)
        .map((sql) => db.prepare(sql)),
    );
    const origin = "https://loopi.test";
    await page.route(`${origin}/**`, async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (path.startsWith("/api/")) {
        const result = await studioApi(
          new Request(req.url(), {
            method: req.method(),
            headers: await req.allHeaders(),
            body: req.postData() || undefined,
          }),
          { DB: db, APP_ORIGIN: origin },
        );
        await route.fulfill({
          status: result.status,
          headers: Object.fromEntries(result.headers.entries()),
          body: await result.text(),
        });
        return;
      }
      const file = join(
        "dist",
        path === "/" ? "index.html" : path.replace(/^\/+/, ""),
      );
      const types: Record<string, string> = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
        ".woff": "font/woff",
        ".woff2": "font/woff2",
      };
      await route.fulfill({
        status: 200,
        contentType: types[extname(file)] || "application/octet-stream",
        body: await readFile(file),
      });
    });
    const account = privateKeyToAccount(generatePrivateKey());
    await page.exposeFunction(
      "cloudTestWallet",
      async ({ method, params }: any) => {
        if (method === "eth_chainId") return "0x1863d";
        if (method === "eth_accounts" || method === "eth_requestAccounts")
          return [account.address];
        if (method === "personal_sign")
          return account.signMessage({ message: { raw: params[0] } });
        throw new Error("Financial signing is prohibited in this test");
      },
    );
    await page.addInitScript(() => {
      (window as any).ethereum = {
        request: (args: any) => (window as any).cloudTestWallet(args),
      };
    });
    await page.goto(origin);
    await expect(
      page.getByText("Wallet sign-in and cloud saving are available.", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Connect wallet", exact: true })
      .click();
    await expect(
      page.getByText(
        "Wallet authenticated. No trading permissions were granted.",
        { exact: true },
      ),
    ).toBeVisible();
    await page
      .getByRole("textbox", { name: "Agent name" })
      .fill("D1 browser agent");
    await page.getByRole("button", { name: "Review my agent" }).click();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Save agent settings" }).click();
    await expect(
      page.getByRole("heading", { name: "D1 browser agent" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Set up wallet", exact: true })
      .click();
    await expect(
      page.getByText("Wallet setup is not available yet."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Create agent wallet/ }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.reload();
    const shortened =
      account.address.toLowerCase().slice(0, 6) +
      "…" +
      account.address.toLowerCase().slice(-4);
    await expect(
      page.getByRole("button", { name: shortened, exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /My agents/ }).click();
    await expect(
      page.getByText("D1 browser agent", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/cloud-studio-${info.project.name}.png`,
      fullPage: true,
    });
  } finally {
    await mf.dispose();
  }
});
