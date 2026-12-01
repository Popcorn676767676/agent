import { describe, expect, it, vi } from "vitest";
import worker from "../cloudflare/free-worker";
describe("free studio deployment", () => {
  const env = { ASSETS: { fetch: vi.fn(async () => new Response("LOOPI")) } };
  it("serves static assets and exposes the missing backend honestly", async () => {
    expect(
      await (await worker.fetch(new Request("https://site.test/"), env)).text(),
    ).toBe("LOOPI");
    const health = await worker.fetch(
      new Request("https://site.test/api/health"),
      env,
    );
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(await health.json()).toMatchObject({
      status: "blocked",
      deployment: "studio-only",
      services: [],
    });
  });
  it("never authenticates a forged session cookie", async () => {
    const result = await worker.fetch(
      new Request("https://site.test/api/session", {
        headers: { cookie: "loopi_session=forged" },
      }),
      env,
    );
    expect(await result.json()).toEqual({ owner: null });
  });
  it("refuses authentication, persistence and execution without pretending success", async () => {
    for (const path of [
      "/api/auth/challenge",
      "/api/auth/verify",
      "/api/agents",
      "/api/agents/test/start",
      "/api",
    ]) {
      const result = await worker.fetch(
        new Request(`https://site.test${path}`, { method: "POST" }),
        env,
      );
      expect(result.status).toBe(503);
      expect(await result.json()).toMatchObject({
        code: "BACKEND_NOT_CONNECTED",
      });
    }
  });
  it("does not disguise API errors as the SPA HTML fallback", async () => {
    const result = await worker.fetch(
      new Request("https://site.test/api/unknown"),
      env,
    );
    expect(result.status).toBe(503);
    expect(result.headers.get("content-type")).toContain("application/json");
  });
});
