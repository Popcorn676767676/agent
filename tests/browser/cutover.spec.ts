import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { studioCutover } from "../../cloudflare/studio-cutover";
import { DEFAULT_CONFIG } from "../../shared/config";
const old = "https://old.loopi.test",
  target = "https://loopi.loopi-agent-studio.workers.dev";
test("old origin automatically moves navigation without sending query values", async ({
  page,
}) => {
  await page.route(old + "/**", async (route) => {
    const response = studioCutover(
      new Request(route.request().url()),
      "redirect",
    )!;
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  });
  await page.route(target + "/**", (route) =>
    route.fulfill({ body: "New studio" }),
  );
  await page.goto(old + "/?private=value");
  await expect(page).toHaveURL(target + "/");
});
test("old origin preserves a local draft and lets its owner download it", async ({
  page,
}) => {
  const draft = JSON.stringify({
    profile: {
      name: "Browser draft",
      description: "Private metadata",
      avatar: "lime",
    },
    config: DEFAULT_CONFIG,
  });
  await page.addInitScript(
    ({ old, draft }) => {
      if (location.origin === old) localStorage.setItem("loopi-draft", draft);
    },
    { old, draft },
  );
  await page.route(old + "/**", async (route) => {
    const response = studioCutover(
      new Request(route.request().url()),
      "redirect",
    )!;
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  });
  await page.goto(old);
  await expect(
    page.getByText("A browser draft is saved", { exact: false }),
  ).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download browser draft" }).click();
  const download = await downloadPromise;
  expect(await readFile((await download.path())!, "utf8")).toBe(draft);
  expect(await page.evaluate(() => localStorage.getItem("loopi-draft"))).toBe(
    draft,
  );
  await expect(page).toHaveURL(old + "/");
});
test("imports a downloaded draft without requesting wallet permissions or saving to the server", async ({
  page,
}) => {
  const draft = {
    profile: {
      name: "Recovered draft",
      description: "Owner text",
      avatar: "mint",
    },
    config: DEFAULT_CONFIG,
  };
  const mutations: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/") && r.method() !== "GET")
      mutations.push(r.url());
  });
  await page.goto("/");
  await page.getByRole("button", { name: "About presets" }).click();
  await page
    .getByLabel("Import browser draft")
    .setInputFiles({
      name: "draft.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(draft)),
    });
  await expect(page.getByRole("textbox", { name: "Agent name" })).toHaveValue(
    "Recovered draft",
  );
  expect(mutations).toEqual([]);
  expect(
    JSON.parse(
      (await page.evaluate(() => localStorage.getItem("loopi-draft")))!,
    ),
  ).toEqual(draft);
});
