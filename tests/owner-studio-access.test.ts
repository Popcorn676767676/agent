import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createApp } from "../server/api";
import { openDb, migrate, type DB } from "../server/db";
import { hash, token } from "../server/auth";
import { studioApi, type StudioDatabase } from "../cloudflare/studio-api";
import { LAUNCH_OWNER } from "../shared/verification-policy";
import { hasStudioAccess } from "../shared/studio-access";
import { DEFAULT_CONFIG } from "../shared/config";
import { walletSessionKey } from "../shared/network";

describe.each(["node", "cloud"] as const)("public studio access: %s", (adapter) => {
  const origin = "https://owner-studio.test";
  const outsider = privateKeyToAccount(generatePrivateKey());
  let db: DB, app: Awaited<ReturnType<typeof createApp>>, cloud: StudioDatabase, mf: Miniflare;
  let ip = 0;
  type Auth = { cookie: string; csrf: string };
  async function call(path: string, method = "GET", body?: unknown, auth?: Auth, extra: Record<string, string> = {}) {
    const headers = { origin, "content-type": "application/json", "cf-connecting-ip": `192.0.2.${++ip}`,
      ...(auth ? { cookie: auth.cookie, "x-csrf-token": auth.csrf } : {}), ...extra };
    if (adapter === "node") {
      const r = await app.inject({ url: "/api" + path, method: method as "GET" | "POST", headers, payload: body as any });
      return { status: r.statusCode, data: r.json(), cookie: String(r.headers["set-cookie"] || "").split(";")[0], cache: r.headers["cache-control"] };
    }
    const r = await studioApi(new Request(origin + "/api" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: cloud, APP_ORIGIN: origin });
    return { status: r.status, data: await r.json() as any, cookie: (r.headers.get("set-cookie") || "").split(";")[0], cache: r.headers.get("cache-control") };
  }
  async function session(owner: string, expired = false): Promise<Auth> {
    const id = token(), csrf = token(), expires = Date.now() + (expired ? -10000 : 60000);
    if (adapter === "node") await db.query("INSERT INTO sessions(id,owner,csrf,expires_at) VALUES($1,$2,$3,$4)", [hash(walletSessionKey(id)), owner, csrf, new Date(expires)]);
    else await cloud.prepare("INSERT INTO sessions(id,owner,csrf,expires_at) VALUES(?,?,?,?)").bind(hash(walletSessionKey(id)), owner, csrf, expires).run();
    return { cookie: `${adapter === "node" ? "runloom_session" : "__Host-runloom_session"}=${id}`, csrf };
  }
  beforeAll(async () => {
    if (adapter === "node") { db = await openDb(); await migrate(db); app = await createApp(db, origin); }
    else {
      mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-10-18", d1Databases: ["DB"] }));
      cloud = await mf.getD1Database("DB") as unknown as StudioDatabase;
      const schema = await readFile("cloudflare/d1/0001_studio.sql", "utf8") + "\n" + await readFile("cloudflare/d1/0002_early_access.sql", "utf8");
      await cloud.batch(schema.trim().split(/;\s*(?=CREATE)/).map(s => cloud.prepare(s)));
    }
  });
  afterAll(async () => { if (adapter === "node") { await app?.close(); await db?.close(); } else await mf?.dispose(); });
  it("allows any authenticated wallet without an application", () => {
    expect(hasStudioAccess(LAUNCH_OWNER)).toBe(true);
    expect(hasStudioAccess(LAUNCH_OWNER.toLowerCase())).toBe(true);
    expect(hasStudioAccess(outsider.address)).toBe(true);
    for (const owner of [null, "", "admin:fake"]) expect(hasStudioAccess(owner)).toBe(false);
  });
  it("rejects anonymous, fabricated, expired and administrator sessions", async () => {
    expect((await call("/agents")).status).toBe(401);
    for (const auth of [{ cookie: `runloom_session=${token()}`, csrf: token() }, await session(LAUNCH_OWNER, true), await session("admin:fake")]) {
      expect((await call("/agents", "GET", undefined, auth)).status).toBe(401);
      expect((await call("/session", "GET", undefined, auth)).data).toMatchObject({ owner: null, studioAccess: false });
    }
  });
  it("does not let an outsider impersonate the owner with a signed challenge", async () => {
    const challenge = await call("/auth/challenge", "POST", { address: LAUNCH_OWNER, chainId: 99901 });
    const rejected = await call("/auth/verify", "POST", { nonce: challenge.data.nonce, signature: await outsider.signMessage({ message: challenge.data.message }) });
    expect([400, 401]).toContain(rejected.status);
    expect(rejected.cookie).toBe("");
  });
  it("opens the studio to a new wallet and existing sessions without submitting an application", async () => {
    const challenge = await call("/auth/challenge", "POST", { address: outsider.address, chainId: 99901 });
    const signed = await call("/auth/verify", "POST", { nonce: challenge.data.nonce, signature: await outsider.signMessage({ message: challenge.data.message }) });
    expect(signed.status).toBe(200);
    expect(signed.data.studioAccess).toBe(true);
    const auth = { cookie: signed.cookie, csrf: signed.data.csrf };
    for (const credentials of [auth, await session(outsider.address.toLowerCase())]) {
      expect((await call("/session", "GET", undefined, credentials)).data.studioAccess).toBe(true);
      expect((await call("/agents", "GET", undefined, credentials)).status).toBe(200);
    }
    const payload = { profile: { name: "Public access test", description: "Local verification only", avatar: "lime" }, config: DEFAULT_CONFIG };
    expect((await call("/agents", "POST", payload, { ...auth, csrf: "wrong" })).status).toBe(403);
    const created = await call("/agents", "POST", payload, auth, { "x-idempotency-key": crypto.randomUUID() });
    expect(created.status).toBe(201);
    expect(created.data.status).toBe("draft");
    expect(created.data.owner).toBe(outsider.address.toLowerCase());
    const otherWallet = await session(LAUNCH_OWNER.toLowerCase());
    expect((await call(`/agents/${created.data.id}`, "GET", undefined, otherWallet)).status).toBe(404);
    expect((await call("/auth/logout", "POST", {}, auth)).status).toBe(200);
    expect((await call("/agents", "GET", undefined, auth)).status).toBe(401);
  });
  it("restores the owner session, saves a draft and keeps CSRF and logout protection", async () => {
    const auth = await session(LAUNCH_OWNER.toLowerCase());
    const restored = await call("/session", "GET", undefined, auth);
    expect(restored.data).toMatchObject({ owner: LAUNCH_OWNER.toLowerCase(), studioAccess: true });
    expect(restored.cache).toBe("no-store");
    expect((await call("/agents", "GET", undefined, auth)).status).toBe(200);
    const payload = { profile: { name: "Recording test", description: "Local verification only", avatar: "lime" }, config: DEFAULT_CONFIG };
    expect((await call("/agents", "POST", payload, { ...auth, csrf: "wrong" })).status).toBe(403);
    expect((await call("/agents", "POST", payload, auth, { origin: "https://other.test" })).status).toBe(403);
    const created = await call("/agents", "POST", payload, auth, { "x-idempotency-key": crypto.randomUUID() });
    expect(created.status).toBe(201);
    expect(created.data.status).toBe("draft");
    expect(created.data.owner).toBe(LAUNCH_OWNER.toLowerCase());
    expect((await call("/auth/logout", "POST", {}, { ...auth, csrf: "wrong" })).status).toBe(403);
    expect((await call("/auth/logout", "POST", {}, auth)).status).toBe(200);
    expect((await call("/agents", "GET", undefined, auth)).status).toBe(401);
  });
});
