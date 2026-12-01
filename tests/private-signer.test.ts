import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allowedSignerRequest,
  signerAuthorized,
  signerContainerEnvironment,
} from "../cloudflare/private-signer";
import { containerEnvironment } from "../cloudflare/settings";
import { safeSignerUrl } from "../server/launch-checks";
import { signerPreflight, engineServices } from "../server/signer-preflight";
import { signerApp } from "../server/signing-service";
import type { DB } from "../server/db";

const token = "test-service-token-not-a-private-key-123456";
const settings = {
  DATABASE_URL: "postgres://user:secret@db/loopi",
  PONS_RPC_URL: "https://rpc.test",
  SIGNER_AUTH_TOKEN: token,
  APP_ORIGIN: "https://loopi.test",
  PONS_START_BLOCK: "123",
};
afterEach(() => vi.unstubAllEnvs());

describe("private signer isolation", () => {
  it("authenticates the private binding and rejects arbitrary routes", async () => {
    const request = (path: string, auth = token, method = "GET") =>
      new Request("http://loopi-signer.internal" + path, {
        method,
        headers: { authorization: `Bearer ${auth}` },
      });
    expect(await signerAuthorized(request("/v1/health"), token)).toBe(true);
    expect(await signerAuthorized(request("/v1/health", "bad"), token)).toBe(
      false,
    );
    expect(await signerAuthorized(request("/v1/health"), undefined)).toBe(
      false,
    );
    expect(allowedSignerRequest(request("/v1/health"))).toBe(true);
    expect(allowedSignerRequest(request("/v1/sign", token, "POST"))).toBe(true);
    expect(allowedSignerRequest(request("/v1/requests/agent-id%3A2%3A0"))).toBe(
      true,
    );
    expect(allowedSignerRequest(request("/v1/requests/agent:2:0:123"))).toBe(
      true,
    );
    expect(allowedSignerRequest(request("/v1/requests/agent%252Fother"))).toBe(
      false,
    );
    expect(allowedSignerRequest(request("/v1/requests/agent%2Fother"))).toBe(
      false,
    );
    expect(allowedSignerRequest(request("/v1/requests/agent%XXother"))).toBe(
      false,
    );
    for (const path of [
      "/",
      "/v1/health?secret=x",
      "/v1/sign",
      "/v1/withdraw",
      "/v1/requests/short",
    ])
      expect(allowedSignerRequest(request(path))).toBe(false);
  });
  it("keeps service credentials out of the web container and rejects key material during provisioning", () => {
    expect(signerContainerEnvironment({ ...settings, PONS_RPC_MIN_SPACING_MS: "250" }).PONS_RPC_MIN_SPACING_MS).toBe("250");
    const web = containerEnvironment(settings, "web");
    expect(web.SIGNER_AUTH_TOKEN).toBeUndefined();
    expect(web.SIGNER_URL).toBeUndefined();
    const engine = containerEnvironment(settings, "engine");
    expect(engine.SIGNER_URL).toBe("http://loopi-signer.internal");
    expect(engine.ENGINE_SERVICES).toBe("none");
    expect(engine.LIVE_TRADING_ENABLED).toBe("false");
    expect(engineServices(engine.ENGINE_SERVICES)).toEqual([]);
    expect(() => engineServices("anything")).toThrow();
    expect(
      signerContainerEnvironment({ ...settings, LIVE_TRADING_ENABLED: "true" })
        .LIVE_TRADING_ENABLED,
    ).toBe("false");
    expect(() =>
      signerContainerEnvironment({
        ...settings,
        OPERATOR_PRIVATE_KEY: "secret",
      }),
    ).toThrow();
    expect(() =>
      signerContainerEnvironment({
        ...settings,
        OPERATOR_KEY_FILE: "/private",
      }),
    ).toThrow();
  });
  it("allows the reserved private origin only for an explicit Cloudflare binding transport", () => {
    expect(safeSignerUrl("http://loopi-signer.internal")).toBe(false);
    expect(
      safeSignerUrl("http://loopi-signer.internal", "cloudflare-binding"),
    ).toBe(true);
    for (const url of [
      "http://loopi-signer.internal.evil.test",
      "http://loopi-signer.internal:8080",
      "http://user:pw@loopi-signer.internal",
      "http://loopi-signer.internal/v1",
    ])
      expect(safeSignerUrl(url, "cloudflare-binding")).toBe(false);
  });
  it("cannot sign in keyless mode even if a process flag is changed", async () => {
    vi.stubEnv("LIVE_TRADING_ENABLED", "true");
    const db = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      transaction: vi.fn(),
    } as unknown as DB;
    const sign = vi.fn();
    const app = await signerApp(db, sign, null, token);
    try {
      const headers = { authorization: `Bearer ${token}` };
      expect(
        (await app.inject({ url: "/v1/health", headers })).json(),
      ).toMatchObject({ operator: null, signingEnabled: false });
      expect(
        (
          await app.inject({
            url: "/v1/sign",
            method: "POST",
            headers,
            payload: {},
          })
        ).statusCode,
      ).toBe(400);
      expect(sign).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it("verifies transport and keyless rejection without claiming the signer is live", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const db = {
      query,
      transaction: async (run: (tx: DB) => Promise<unknown>) =>
        run({ query } as unknown as DB),
    } as unknown as DB;
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ chainId: 4663, operator: null, signingEnabled: false }),
      )
      .mockResolvedValueOnce(new Response("Disabled", { status: 400 }));
    const result = await signerPreflight(
      db,
      {
        SIGNER_URL: "http://loopi-signer.internal",
        SIGNER_TRANSPORT: "cloudflare-binding",
        SIGNER_AUTH_TOKEN: token,
      },
      request,
    );
    expect(result.connected).toBe(true);
    expect(result.signingEnabled).toBe(false);
    expect(
      query.mock.calls.some(
        ([, params]) => params[0] === "signer" && params[1] === false,
      ),
    ).toBe(true);
    expect(
      request.mock.calls.every(([, opts]) => opts.redirect === "error"),
    ).toBe(true);
  });
  it("never probes signing on a live or unrecognized identity and redacts failures", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({
          chainId: 4663,
          operator: "0x123",
          signingEnabled: true,
        }),
      );
    const db = {
      query,
      transaction: async (run: (tx: DB) => Promise<unknown>) =>
        run({ query } as unknown as DB),
    } as unknown as DB;
    const result = await signerPreflight(
      db,
      { SIGNER_URL: "https://signer.test", SIGNER_AUTH_TOKEN: token },
      request,
    );
    expect(result.connected).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(query.mock.calls)).not.toContain(token);
  });
});
