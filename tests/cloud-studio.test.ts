import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
// General multi-owner lifecycle; owner-only access has its own adapter tests.
vi.mock("../shared/early-access", async (original) => ({
  ...await original<typeof import("../shared/early-access")>(), EARLY_ACCESS_ENABLED: false,
}));
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile } from "node:fs/promises";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import {
  studioApi,
  cleanupStudio,
  type StudioDatabase,
} from "../cloudflare/studio-api";
import { DEFAULT_CONFIG } from "../shared/config";
import elysiumDeployments from "../config/elysium-deployments.json";

const origin = "https://loopi.test";
let mf: Miniflare, db: StudioDatabase;
let ip = 0;
const account = privateKeyToAccount(generatePrivateKey());
const second = privateKeyToAccount(generatePrivateKey());
const payload = {
  profile: { name: "Test agent", description: "Test only", avatar: "lime" },
  config: DEFAULT_CONFIG,
};
type Auth = { cookie: string; csrf: string };
async function call(
  path: string,
  method = "GET",
  body?: unknown,
  auth?: Auth,
  extra: Record<string, string> = {},
) {
  return studioApi(
    new Request(origin + "/api" + path, {
      method,
      headers: {
        origin,
        "content-type": "application/json",
        "cf-connecting-ip": `192.0.2.${++ip}`,
        ...(auth ? { cookie: auth.cookie, "x-csrf-token": auth.csrf } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { DB: db, APP_ORIGIN: origin },
  );
}
async function signIn(who = account): Promise<Auth> {
  const c = (await (
    await call("/auth/challenge", "POST", {
      address: who.address,
      chainId: 99901,
    })
  ).json()) as any;
  const r = await call("/auth/verify", "POST", {
    nonce: c.nonce,
    signature: await who.signMessage({ message: c.message }),
  });
  expect(r.status).toBe(200);
  const data = (await r.json()) as any;
  return {
    cookie: r.headers.get("set-cookie")!.split(";")[0],
    csrf: data.csrf,
  };
}
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "studio-test",
          modules: true,
          script: "export default { fetch() { return new Response('ok') } }",
          compatibilityDate: "2026-10-18",
          d1Databases: ["DB"],
        },
      ],
    }),
  );
  db = (await mf.getD1Database("DB")) as unknown as StudioDatabase;
  const schema = await readFile("cloudflare/d1/0001_studio.sql", "utf8");
  await db.batch(
    schema
      .trim()
      .split(/;\s*(?=CREATE)/)
      .map((sql) => db.prepare(sql)),
  );
});
afterAll(async () => {
  await mf?.dispose();
});
afterEach(() => vi.restoreAllMocks());
describe("Cloudflare D1 wallet authentication and persistence", () => {
  it("reports verified Elysium contracts without enabling trading", async () => {
    const unconfigured = await (await call("/platform")).json();
    expect(unconfigured).toMatchObject({ verifiedDeployments: null, executionEnabled: false });
    const env = { DB: db, APP_ORIGIN: origin, ELYSIUM_DEPLOYMENT_BUNDLE_ID: elysiumDeployments.bundleId };
    const platform = await studioApi(new Request(`${origin}/api/platform`), env);
    const health = await studioApi(new Request(`${origin}/api/health`), env);
    expect(await platform.json()).toMatchObject({ verifiedDeployments: elysiumDeployments, executionEnabled: false });
    expect(await health.json()).toMatchObject({ verifiedDeployments: elysiumDeployments, capabilities: { trading: false } });
  });
  it("authenticates a real message signature with origin/chain binding and a secure cookie", async () => {
    const c = (await (
      await call("/auth/challenge", "POST", {
        address: account.address,
        chainId: 99901,
      })
    ).json()) as any;
    expect(c.message).toContain(`URI: ${origin}\nVersion: 1\nChain ID: 99901`);
    const r = await call("/auth/verify", "POST", {
      nonce: c.nonce,
      signature: await account.signMessage({ message: c.message }),
    });
    expect(r.status).toBe(200);
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly; Secure; SameSite=Strict; Path=/");
    const session = (await (
      await call("/session", "GET", undefined, undefined, { cookie })
    ).json()) as any;
    expect(session.owner).toBe(account.address.toLowerCase());
    expect(session.csrf).toHaveLength(64);
  });
  it("accepts only one of two simultaneous signature replays", async () => {
    const c = (await (
      await call("/auth/challenge", "POST", {
        address: account.address,
        chainId: 99901,
      })
    ).json()) as any;
    const body = {
      nonce: c.nonce,
      signature: await account.signMessage({ message: c.message }),
    };
    const results = await Promise.all([
      call("/auth/verify", "POST", body),
      call("/auth/verify", "POST", body),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });
  it("rejects expired challenges, wrong signers, forged sessions and wrong chain/origin", async () => {
    for (const expired of [false, true]) {
      const c = (await (
        await call("/auth/challenge", "POST", {
          address: account.address,
          chainId: 99901,
        })
      ).json()) as any;
      if (expired)
        await db
          .prepare("UPDATE auth_nonces SET expires_at=0 WHERE nonce=?")
          .bind(c.nonce)
          .run();
      expect(
        (
          await call("/auth/verify", "POST", {
            nonce: c.nonce,
            signature: await (expired ? account : second).signMessage({
              message: c.message,
            }),
          })
        ).status,
      ).toBe(401);
    }
    expect(
      (
        await call("/auth/challenge", "POST", {
          address: account.address,
          chainId: 1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          "/auth/challenge",
          "POST",
          { address: account.address, chainId: 99901 },
          undefined,
          { origin: "https://attacker.test" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call("/agents", "GET", undefined, undefined, {
          cookie: "__Host-runloom_session=" + "0".repeat(64),
        })
      ).status,
    ).toBe(401);
  });
  it("creates exactly one agent for concurrent retries, isolates owners, and records config versions atomically", async () => {
    const auth = await signIn(),
      other = await signIn(second),
      key = crypto.randomUUID();
    const responses = await Promise.all([
      call("/agents", "POST", payload, auth, { "x-idempotency-key": key }),
      call("/agents", "POST", payload, auth, { "x-idempotency-key": key }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([201, 201]);
    const [a, b] = (await Promise.all(responses.map((r) => r.json()))) as any[];
    expect(a.id).toBe(b.id);
    expect(a.owner).toBe(account.address.toLowerCase());
    expect(a.request_digest).toBeUndefined();
    expect(
      (await call(`/agents/${a.id}`, "GET", undefined, other)).status,
    ).toBe(404);
    expect(
      (
        await call(`/agents/${a.id}`, "PUT", { ...payload, version: 1 }, auth, {
          "x-csrf-token": "bad",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          "/agents",
          "POST",
          { ...payload, profile: { ...payload.profile, name: "Changed" } },
          auth,
          { "x-idempotency-key": key },
        )
      ).status,
    ).toBe(409);
    const edits = await Promise.all([
      call(`/agents/${a.id}`, "PUT", { ...payload, version: 1 }, auth),
      call(`/agents/${a.id}`, "PUT", { ...payload, version: 1 }, auth),
    ]);
    expect(edits.map((r) => r.status).sort()).toEqual([200, 409]);
    const history = await db
      .prepare(
        "SELECT version FROM configurations WHERE agent_id=? ORDER BY version",
      )
      .bind(a.id)
      .all();
    expect(history.results).toEqual([{ version: 1 }, { version: 2 }]);
    expect(
      (
        await call(
          `/agents/${a.id}/action`,
          "POST",
          { action: "activate" },
          auth,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          `/agents/${a.id}/preview`,
          "POST",
          { action: "create-wallet" },
          auth,
        )
      ).status,
    ).toBe(409);
    const detail = (await (
      await call(`/agents/${a.id}`, "GET", undefined, auth)
    ).json()) as any;
    expect(detail.agent.wallet).toBeNull();
    expect(detail.agent.status).toBe("awaiting authorization");
    expect(detail.transactions).toEqual([]);
    expect(
      (
        await call(
          `/agents/${a.id}/action`,
          "POST",
          { action: "archive" },
          auth,
        )
      ).status,
    ).toBe(200);
    expect(
      (await call(`/agents/${a.id}/action`, "POST", { action: "pause" }, auth))
        .status,
    ).toBe(409);
  });
  it("invalidates the session on logout", async () => {
    const auth = await signIn();
    const r = await call("/auth/logout", "POST", undefined, auth);
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(
      await (await call("/session", "GET", undefined, auth)).json(),
    ).toEqual({ owner: null, studioAccess: false });
  });
  it("enforces challenge limits across requests and deletes only expired auth data", async () => {
    // Keep all eleven requests in the same fixed-window rate-limit bucket.
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const headers = { "cf-connecting-ip": "198.51.100.1" };
    for (let n = 0; n < 10; n++)
      expect(
        (
          await call(
            "/auth/challenge",
            "POST",
            { address: account.address, chainId: 99901 },
            undefined,
            headers,
          )
        ).status,
      ).toBe(200);
    expect(
      (
        await call(
          "/auth/challenge",
          "POST",
          { address: account.address, chainId: 99901 },
          undefined,
          headers,
        )
      ).status,
    ).toBe(429);
    const auth = await signIn();
    await db
      .prepare(
        "INSERT INTO auth_nonces(nonce,address,message,expires_at) VALUES('expired','test','test',0)",
      )
      .run();
    await cleanupStudio(db);
    expect(
      await db
        .prepare("SELECT * FROM auth_nonces WHERE nonce='expired'")
        .first(),
    ).toBeNull();
    expect(
      ((await (await call("/session", "GET", undefined, auth)).json()) as any)
        .owner,
    ).toBe(account.address.toLowerCase());
  });
});
