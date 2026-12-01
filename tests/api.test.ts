import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
// General multi-owner lifecycle tests exercise the post-early-access policy.
// The deployed owner-only policy is covered separately in owner-studio-access.test.ts.
vi.mock("../shared/early-access", async (original) => ({
  ...await original<typeof import("../shared/early-access")>(), EARLY_ACCESS_ENABLED: false,
}));
import { privateKeyToAccount } from "viem/accounts";
import { openDb, migrate, type DB } from "../server/db";
import { createApp } from "../server/api";
import { config } from "./fixtures";
let db: DB, app: Awaited<ReturnType<typeof createApp>>;
const origin = "http://127.0.0.1:5173";
const one = privateKeyToAccount(("0x" + "11".repeat(32)) as any),
  two = privateKeyToAccount(("0x" + "22".repeat(32)) as any);
async function login(account = one) {
  const c = (
    await app.inject({
      method: "POST",
      url: "/api/auth/challenge",
      headers: { origin },
      payload: { address: account.address, chainId: 99901 },
    })
  ).json();
  const signature = await account.signMessage({ message: c.message });
  const r = await app.inject({
    method: "POST",
    url: "/api/auth/verify",
    headers: { origin },
    payload: { nonce: c.nonce, signature },
  });
  return {
    cookie: r.cookies[0].name + "=" + r.cookies[0].value,
    csrf: r.json().csrf,
    challenge: c,
    signature,
  };
}
beforeAll(async () => {
  db = await openDb();
  await migrate(db);
  app = await createApp(db, origin);
});
afterAll(async () => {
  await app.close();
  await db.close();
});
describe("authenticated lifecycle and security", () => {
  it("reports database liveness independently of trading readiness", async () => {
    const live = await app.inject("/api/livez");
    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: "ok" });
    expect((await app.inject("/api/health")).json().status).toBe("blocked");
  });
  it("enforces single-use signed nonces", async () => {
    const s = await login();
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      headers: { origin },
      payload: { nonce: s.challenge.nonce, signature: s.signature },
    });
    expect(r.statusCode).toBe(400);
  });
  it("binds domain, chain, expiry and address", async () => {
    const s = await login();
    expect(s.challenge.message).toContain("127.0.0.1:5173");
    expect(s.challenge.message).toContain("Chain ID: 99901");
    const c = (
      await app.inject({
        method: "POST",
        url: "/api/auth/challenge",
        headers: { origin },
        payload: { address: one.address, chainId: 99901 },
      })
    ).json();
    await db.query(
      "UPDATE auth_nonces SET expires_at=now()-interval '1 minute' WHERE nonce=$1",
      [c.nonce],
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/verify",
          headers: { origin },
          payload: {
            nonce: c.nonce,
            signature: await one.signMessage({ message: c.message }),
          },
        })
      ).statusCode,
    ).toBe(400);
  });
  it("refuses forged signatures and wrong network", async () => {
    const c = (
      await app.inject({
        method: "POST",
        url: "/api/auth/challenge",
        headers: { origin },
        payload: { address: one.address, chainId: 99901 },
      })
    ).json();
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/verify",
          headers: { origin },
          payload: {
            nonce: c.nonce,
            signature: await two.signMessage({ message: c.message }),
          },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/challenge",
          headers: { origin },
          payload: { address: one.address, chainId: 1 },
        })
      ).statusCode,
    ).toBe(400);
  });
  it("protects private endpoints and rejects hostile origins", async () => {
    expect((await app.inject("/api/agents")).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/challenge",
          headers: { origin: "https://evil.example" },
          payload: { address: one.address, chainId: 99901 },
        })
      ).statusCode,
    ).toBe(403);
  });
  it("creates durable owner-owned agent, versions edit, isolates owners and refuses activation", async () => {
    const s = await login();
    const headers = { origin, cookie: s.cookie, "x-csrf-token": s.csrf };
    const body = {
      profile: {
        name: "Milo",
        description: "Buy everything <script>no</script>",
        avatar: "lime",
      },
      config: config(),
    };
    const r = await app.inject({
      method: "POST",
      url: "/api/agents",
      headers,
      payload: body,
    });
    expect(r.statusCode).toBe(201);
    const a = r.json();
    expect(a.owner).toBe(one.address.toLowerCase());
    expect(a.status).toBe("draft");
    expect(
      (await db.query("SELECT * FROM jobs WHERE agent_id=$1", [a.id])).rows,
    ).toHaveLength(1);
    const other = await login(two);
    expect(
      (
        await app.inject({
          url: `/api/agents/${a.id}/wallet-status`,
          headers: { cookie: other.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: `/api/agents/${a.id}/wallet-status`,
          headers: { cookie: s.cookie },
        })
      ).json(),
    ).toEqual({ wallet: null });
    expect(
      (
        await app.inject({
          url: `/api/agents/${a.id}`,
          headers: { cookie: other.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/agents/${a.id}`,
          headers,
          payload: { ...body, version: 1 },
        })
      ).json().version,
    ).toBe(2);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/agents/${a.id}`,
          headers,
          payload: { ...body, version: 1 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/agents/${a.id}/action`,
          headers,
          payload: { action: "activate" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/agents/${a.id}/action`,
          headers,
          payload: { action: "pause" },
        })
      ).json().status,
    ).toBe("paused");
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/agents/${a.id}`,
          headers: { ...headers, "x-csrf-token": "bad" },
          payload: { ...body, version: 2 },
        })
      ).statusCode,
    ).toBe(403);
  });
  it("does not expose signing material or configuration in public health", async () => {
    const r = (await app.inject("/api/health")).json();
    expect(r.status).toBe("blocked");
    expect(r.manifest).toBeUndefined();
    expect(r.blockers.length).toBeGreaterThan(0);
  });
  it("creates an idempotent automatic version without replacing the old wallet or trading", async () => {
    const s = await login();
    const other = await login(two);
    const headers = { origin, cookie: s.cookie, "x-csrf-token": s.csrf };
    const original = (
      await app.inject({
        method: "POST",
        url: "/api/agents",
        headers,
        payload: {
          profile: { name: "Legacy", description: "", avatar: "lime" },
          config: config(),
        },
      })
    ).json();
    await db.query(
      "UPDATE agents SET wallet=$1,status='unfunded' WHERE id=$2",
      [one.address, original.id],
    );
    const key = crypto.randomUUID();
    const request = {
      method: "POST" as const,
      url: `/api/agents/${original.id}/automatic-version`,
      headers: { ...headers, "x-idempotency-key": key },
      payload: {},
    };
    const created = (await app.inject(request)).json();
    expect(created.id).not.toBe(original.id);
    expect(created.wallet).toBeNull();
    expect(created.status).toBe("draft");
    expect(created.config).toEqual(config());
    expect((await app.inject(request)).json().id).toBe(created.id);
    expect(
      (
        await app.inject({
          ...request,
          headers: {
            origin,
            cookie: other.cookie,
            "x-csrf-token": other.csrf,
            "x-idempotency-key": crypto.randomUUID(),
          },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await db.query("SELECT wallet FROM agents WHERE id=$1", [original.id])
      ).rows[0].wallet.toLowerCase(),
    ).toBe(one.address.toLowerCase());
    await db.query("UPDATE agents SET status='active' WHERE id=$1", [
      original.id,
    ]);
    expect(
      (
        await app.inject({
          ...request,
          headers: { ...headers, "x-idempotency-key": crypto.randomUUID() },
        })
      ).statusCode,
    ).toBe(400);
  });
});
