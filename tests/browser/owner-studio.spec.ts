import { test, expect, type Page } from "@playwright/test";
import { LAUNCH_OWNER } from "../../shared/verification-policy";
import { EARLY_ACCESS_ENABLED } from "../../shared/early-access";

test.skip(!EARLY_ACCESS_ENABLED, "Owner-only entry is retired while public studio access is open.");

// UI fixtures only. Real signature verification and persistence are tested in
// owner-studio-access.test.ts; no production wallet or transaction is used here.
async function fixture(page: Page, options: { restored?: boolean; outsider?: boolean; denied?: boolean } = {}) {
  let authenticated = !!options.restored;
  const session = () => authenticated
    ? { owner: LAUNCH_OWNER.toLowerCase(), csrf: "test-csrf", studioAccess: !options.denied }
    : { owner: null, studioAccess: false };
  await page.route("**/api/session", route => route.fulfill({ json: session() }));
  await page.route("**/api/health", route => route.fulfill({ json: { status: "blocked", blockers: ["Local test: live trading disabled"], services: [] } }));
  await page.route("**/api/agents", route => route.fulfill({ json: [] }));
  await page.route("**/api/auth/challenge", route => route.fulfill({ json: { nonce: "a".repeat(64), message: "Local UI test sign-in. No trading authorization." } }));
  await page.route("**/api/auth/verify", route => { authenticated = true; return route.fulfill({ json: session() }); });
  await page.route("**/api/auth/logout", route => { authenticated = false; return route.fulfill({ json: { ok: true } }); });
  await page.addInitScript(({ owner, outsider }) => {
    const callbacks: Record<string, Set<() => void>> = {};
    (window as any).walletMethods = [];
    (window as any).walletAccount = outsider ? "0x" + "22".repeat(20) : owner;
    (window as any).walletChange = (event: string) => callbacks[event]?.forEach(cb => cb());
    (window as any).ethereum = {
      on: (event: string, cb: () => void) => (callbacks[event] ||= new Set()).add(cb),
      removeListener: (event: string, cb: () => void) => callbacks[event]?.delete(cb),
      request: async ({ method }: { method: string }) => {
        (window as any).walletMethods.push(method);
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [(window as any).walletAccount];
        if (method === "eth_chainId") return "0x1863d";
        if (method === "personal_sign") return "0x" + "ab".repeat(65);
        throw new Error("Unexpected wallet operation: " + method);
      },
    };
  }, { owner: LAUNCH_OWNER, outsider: options.outsider });
  return { expire: () => { authenticated = false; } };
}

test("public routes remain closed even when the owner has a session", async ({ page }) => {
  await fixture(page, { restored: true });
  for (const path of ["/agentstudio", "/myagents", "/launch", "/?owner=true"]) {
    await page.goto(path);
    if (path.startsWith("/?")) await page.getByRole("button", { name: "Agent studio", exact: true }).click();
    await expect(page.getByLabel("Wallet address", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect wallet", exact: true })).toHaveCount(0);
  }
  expect(await page.evaluate(() => (window as any).walletMethods)).toEqual([]);
});

test("recording entry requires sign-in and ignores browser navigation spoofing", async ({ page }) => {
  await fixture(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("loopi-navigation", JSON.stringify({ page: "studio" }));
    localStorage.setItem("studioAccess", "true");
  });
  await page.goto("/recording");
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect wallet", exact: true })).toBeEnabled();
  await expect(page.getByRole("radio")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).walletMethods)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/owner-access-${test.info().project.name}.png`, fullPage: true });
});

test("a different wallet cannot enter or trigger a sign-in signature", async ({ page }) => {
  await fixture(page, { outsider: true });
  await page.goto("/recording");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("reserved for the owner wallet");
  await expect(page.getByRole("radio")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).walletMethods)).toEqual(["eth_requestAccounts"]);
});

test("server refusal cannot be overridden by the owner's browser address", async ({ page }) => {
  await fixture(page, { denied: true });
  await page.goto("/recording");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("reserved for the owner wallet");
  await expect(page.getByRole("radio")).toHaveCount(0);
});

test("owner signs in, opens the full studio, reloads and signs out", async ({ page }) => {
  await fixture(page);
  await page.goto("/recording");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Wallet authenticated");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Agent name", exact: true })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(5);
  await page.screenshot({ path: `artifacts/owner-studio-${test.info().project.name}.png`, fullPage: true });
  await page.reload();
  await expect(page.getByRole("radio")).toHaveCount(5);
  const methods = await page.evaluate(() => (window as any).walletMethods as string[]);
  expect(methods).not.toContain("personal_sign");
  expect(methods.some(method => /send|signTransaction/i.test(method))).toBe(false);
  await page.getByRole("button", { name: /0x6695…0caa/i }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
});

for (const event of ["accountsChanged", "chainChanged"]) {
  test(`${event} immediately locks the studio`, async ({ page }) => {
    await fixture(page, { restored: true });
    await page.goto("/recording/");
    await page.getByRole("button", { name: "Agent studio", exact: true }).click();
    await expect(page.getByRole("radio")).toHaveCount(5);
    await page.evaluate(event => (window as any).walletChange(event), event);
    await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(0);
  });
}

test("an expired server session locks the studio when the window regains focus", async ({ page }) => {
  const control = await fixture(page, { restored: true });
  await page.goto("/recording");
  await page.getByRole("button", { name: "Agent studio", exact: true }).click();
  control.expire();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
});

test("a stored owner session with a different selected wallet stays locked", async ({ page }) => {
  await fixture(page, { restored: true, outsider: true });
  await page.goto("/recording");
  await expect(page.getByRole("button", { name: "Connect wallet", exact: true })).toBeEnabled();
  await expect(page.getByRole("radio")).toHaveCount(0);
});
