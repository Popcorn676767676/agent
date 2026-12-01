import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEnvironment } from "../server/environment";
import {
  containerEnvironment,
  gatewayHeaders,
  containerDiagnostic,
  containerRequest,
} from "../cloudflare/settings";
import { migrate, openDb, type DB } from "../server/db";
import pg from "pg";
import { environmentRevision } from "../shared/live-release";
import { loadManifest } from "../server/pons";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const settings = {
  APP_ORIGIN: "https://agents.test",
  DATABASE_URL: "postgres://test:test@database/loopi",
};
describe("production deployment boundaries", () => {
  it("isolates the optional catch-up request budget from the web service", () => {
    const input = { ...settings, PONS_RPC_URL: "https://rpc.test", PONS_START_BLOCK: "1", PONS_RPC_MIN_SPACING_MS: "250", ENGINE_RPC_MIN_SPACING_MS: "50" };
    expect(containerEnvironment(input, "engine").PONS_RPC_MIN_SPACING_MS).toBe("50");
    expect(containerEnvironment(input, "web").PONS_RPC_MIN_SPACING_MS).toBe("250");
    expect(containerEnvironment(input, "web")).not.toHaveProperty("ENGINE_RPC_MIN_SPACING_MS");
  });
  it("passes free RPC pacing and bundler selection to containers", () => {
    const input = { ...settings, PONS_RPC_URL:"https://rpc.test", PONS_ARCHIVE_RPC_URL:"https://archive.test", PONS_START_BLOCK:"1", PONS_RPC_MIN_SPACING_MS:"250", AGENT_BUNDLER_PROVIDER:"pimlico" };
    for (const role of ["web", "engine"] as const) {
      const env = containerEnvironment(input, role);
      expect(env.PONS_RPC_MIN_SPACING_MS).toBe("250");
      expect(env.PONS_ARCHIVE_RPC_URL).toBe("https://archive.test");
      expect(env.AGENT_BUNDLER_PROVIDER).toBe("pimlico");
    }
  });
  it("keeps the engine running across UI releases but detects engine and RPC changes", async () => {
    const initial = {
      ...settings,
      PONS_RPC_URL: "https://rpc.test",
      PONS_START_BLOCK: "1",
      DEPLOYMENT_REVISION: "ui-v1",
      ENGINE_DEPLOYMENT_REVISION: "engine-v1",
    };
    const hash = async (value: typeof initial, role: "web" | "engine") =>
      environmentRevision(containerEnvironment(value, role));
    const nextUi = { ...initial, DEPLOYMENT_REVISION: "ui-v2" };
    expect(await hash(nextUi, "engine")).toBe(await hash(initial, "engine"));
    expect(await hash(nextUi, "web")).not.toBe(await hash(initial, "web"));
    expect(
      await hash(
        { ...initial, ENGINE_DEPLOYMENT_REVISION: "engine-v2" },
        "engine",
      ),
    ).not.toBe(await hash(initial, "engine"));
    expect(
      await hash(
        { ...initial, PONS_RPC_URL: "https://new-rpc.test" },
        "engine",
      ),
    ).not.toBe(await hash(initial, "engine"));
    const legacy = { ...initial, ENGINE_DEPLOYMENT_REVISION: undefined };
    expect(containerEnvironment(legacy, "engine").DEPLOYMENT_REVISION).toBe(
      "ui-v1",
    );
    expect(
      await environmentRevision(
        containerEnvironment(
          { ...legacy, ENGINE_DEPLOYMENT_REVISION: "ui-v1" },
          "engine",
        ),
      ),
    ).toBe(await environmentRevision(containerEnvironment(legacy, "engine")));
  });
  it("uses private D1 without passing a retired PostgreSQL connection into containers", () => {
    const env = containerEnvironment(
      { ...settings, DB_BACKEND: "d1", D1_AUTH_TOKEN: "d".repeat(64) },
      "web",
    );
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.D1_URL).toBe("http://loopi-db.internal");
    expect(() => loadEnvironment(env)).not.toThrow();
    expect(() =>
      loadEnvironment({ ...env, D1_URL: "https://public-proxy.test" }),
    ).toThrow();
    expect(() =>
      loadEnvironment({ ...env, DATABASE_URL: settings.DATABASE_URL }),
    ).toThrow();
  });
  it("uses private HTTP for container forwarding without losing the original POST", async () => {
    const original = new Request("https://agents.test/api/agents?mode=save", {
      method: "POST",
      headers: {
        origin: "https://agents.test",
        "content-type": "application/json",
        "x-csrf-token": "sample",
      },
      body: JSON.stringify({ name: "test" }),
    });
    const forwarded = containerRequest(original);
    expect(forwarded.url).toBe("http://agents.test/api/agents?mode=save");
    expect(forwarded.method).toBe("POST");
    expect(forwarded.headers.get("origin")).toBe("https://agents.test");
    expect(forwarded.headers.get("x-csrf-token")).toBe("sample");
    expect(await forwarded.json()).toEqual({ name: "test" });
  });
  it("redacts operational diagnostics before logging provider errors", () => {
    const safe = containerDiagnostic(
      new Error(
        "Cannot reach postgres://user:pass@db/path or https://rpc/key; password=example opaque-secret\nstack",
      ),
      ["opaque-secret"],
    );
    expect(safe).not.toMatch(/user:pass|rpc\/key|example|opaque-secret|stack/);
    expect(safe).toContain("Cannot reach");
  });
  it("cannot downgrade PostgreSQL TLS through URL parameters", async () => {
    vi.stubEnv("DATABASE_TLS", "verify-full");
    let options: any;
    vi.spyOn(pg, "Pool").mockImplementation(function (config: any) {
      options = config;
      return { end: async () => {} } as any;
    });
    const db = await openDb(
      "postgres://user:password@db/loopi?ssl=no-verify&sslmode=disable&sslnegotiation=direct&uselibpqcompat=true",
    );
    expect(options.ssl.rejectUnauthorized).toBe(true);
    expect(new URL(options.connectionString).search).toBe("");
    await db.close();
  });
  it("requires external durable storage, exact HTTPS origin and certificate verification", () => {
    const base = {
      NODE_ENV: "production",
      ...settings,
      DATABASE_TLS: "verify-full",
    };
    expect(() => loadEnvironment(base)).not.toThrow();
    for (const overrides of [
      { DATABASE_URL: "" },
      { APP_ORIGIN: "http://agents.test" },
      { APP_ORIGIN: "https://agents.test/path" },
      { DATABASE_TLS: "require" },
    ])
      expect(() => loadEnvironment({ ...base, ...overrides })).toThrow();
  });
  it("rejects conflicting mounted secrets without printing values", () => {
    expect(() =>
      loadEnvironment({
        DATABASE_URL: "secret-value",
        DATABASE_URL_FILE: "nonexistent",
      }),
    ).toThrow("Configure either DATABASE_URL");
    expect(() =>
      loadEnvironment({ SIGNER_AUTH_TOKEN_FILE: "nonexistent" }),
    ).toThrow("Cannot read mounted SIGNER_AUTH_TOKEN_FILE");
  });
  it("never passes operator material or enables signing from Worker variables", () => {
    const env = containerEnvironment(
      {
        ...settings,
        OPERATOR_KEY_FILE: "private",
        OPERATOR_KEY: "secret",
        SIGNER_AUTH_TOKEN: "secret",
        LIVE_TRADING_ENABLED: "true",
      },
      "web",
    );
    expect(env.LIVE_TRADING_ENABLED).toBe("false");
    expect(env.OPERATOR_KEY).toBeUndefined();
    expect(env.OPERATOR_KEY_FILE).toBeUndefined();
    expect(env.SIGNER_AUTH_TOKEN).toBeUndefined();
    expect(env.DATABASE_TLS).toBe("verify-full");
  });
  it("rejects placeholder origins and incomplete engine configuration", () => {
    expect(() =>
      containerEnvironment(
        { ...settings, APP_ORIGIN: "https://loopi.example.com" },
        "web",
      ),
    ).toThrow();
    expect(() => containerEnvironment(settings, "engine")).toThrow();
    expect(() =>
      containerEnvironment(
        {
          ...settings,
          PONS_RPC_URL: "https://rpc.test",
          PONS_START_BLOCK: "123",
        },
        "engine",
      ),
    ).not.toThrow();
  });
  it("replaces spoofed forwarding headers with the edge-observed client address", () => {
    const headers = gatewayHeaders(
      new Headers({
        "x-forwarded-for": "attacker",
        forwarded: "for=attacker",
        "x-forwarded-host": "attacker",
        "x-real-ip": "attacker",
        cookie: "session=sample",
        origin: "https://agents.test",
      }),
      "192.0.2.10",
    );
    expect(headers.get("x-forwarded-for")).toBe("192.0.2.10");
    expect(headers.has("forwarded")).toBe(false);
    expect(headers.has("x-forwarded-host")).toBe(false);
    expect(headers.has("x-real-ip")).toBe(false);
    expect(headers.get("cookie")).toBe("session=sample");
    expect(headers.get("origin")).toBe("https://agents.test");
  });
  it("serializes PostgreSQL migrations on the transaction connection", async () => {
    const statements: string[] = [];
    const tx = {
      query: async (sql: string) => {
        statements.push(sql);
        return { rows: [] };
      },
    } as unknown as DB;
    const db = {
      kind: "postgres",
      query: () => {
        throw new Error("Wrong connection");
      },
      transaction: async (fn: (tx: DB) => Promise<void>) => fn(tx),
    } as unknown as DB;
    await migrate(db);
    expect(statements[0]).toBe("SELECT pg_advisory_xact_lock(4663, 20261018)");
    expect(statements.some((s) => s.includes("CREATE TABLE"))).toBe(true);
  });
  it("rejects malformed or ambiguous JSON manifests", async () => {
    vi.stubEnv("VERIFIED_MANIFEST_JSON", "not-json");
    expect(await loadManifest()).toBeNull();
    vi.stubEnv("VERIFIED_MANIFEST_PATH", "conflicting.json");
    expect(await loadManifest()).toBeNull();
  });
});
