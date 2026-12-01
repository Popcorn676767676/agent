import { describe, it, expect, vi } from "vitest";
import { launchChecks, safeSignerUrl } from "../server/launch-checks";
import { signerApp } from "../server/signing-service";
import type { DB } from "../server/db";

describe("launch preflight", () => {
  it("does not mistake site hosting or public RPC for execution readiness", () => {
    const checks = launchChecks({ APP_ORIGIN: "https://loopi-studio.loopi-agent-studio.workers.dev", PONS_RPC_URL: "https://rpc.mainnet.chain.robinhood.com", LIVE_TRADING_ENABLED: "true" }, null);
    expect(checks.find(c => c.check === "Canonical HTTPS origin")?.ok).toBe(true);
    expect(checks.find(c => c.check === "Production RPC")?.ok).toBe(false);
    expect(checks.filter(c => c.ok)).toHaveLength(1);
  });
  it("rejects unsafe signer transports and credentials embedded in URLs", () => {
    for (const value of [undefined, "http://signer.example.net", "https://user:secret@signer.example.net", "https://signer.example.net?token=secret", "https://signer.example.net/path", "file:///signer", "http://127.0.0.1.evil.test"]) expect(safeSignerUrl(value)).toBe(false);
    for (const value of ["http://127.0.0.1:3002", "http://[::1]:3002", "https://signer.example.net"]) expect(safeSignerUrl(value)).toBe(true);
  });
  it("does not leak secrets or accept placeholders and zero start blocks", () => {
    const checks = launchChecks({ APP_ORIGIN: "https://loopi.example.com", DATABASE_URL: "postgres://user:private-password@db/loopi", DATABASE_TLS: "disable", SIGNER_AUTH_TOKEN: "short-secret", PONS_START_BLOCK: "0" }, null);
    expect(checks.every(c => !c.ok)).toBe(true);
    expect(JSON.stringify(checks)).not.toMatch(/private-password|short-secret/);
  });
});

it("authenticates signer health without signing and fails closed when its database fails", async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const sign = vi.fn();
  const operator = "0x0000000000000000000000000000000000000001";
  const token = "test-token-with-at-least-32-characters";
  const app = await signerApp({ query } as unknown as DB, sign, operator, token);
  try {
    expect((await app.inject({ url: "/v1/health" })).statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
    const result = await app.inject({ url: "/v1/health", headers: { authorization: `Bearer ${token}` } });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ operator, chainId: 4663, signingEnabled: false });
    expect(result.headers["cache-control"]).toBe("no-store");
    query.mockRejectedValueOnce(new Error("postgres://secret:password@private-db"));
    const failed = await app.inject({ url: "/v1/health", headers: { authorization: `Bearer ${token}` } });
    expect(failed.statusCode).toBe(503);
    expect(failed.body).not.toMatch(/password|private-db/);
    expect(sign).not.toHaveBeenCalled();
  } finally { await app.close(); }
});
