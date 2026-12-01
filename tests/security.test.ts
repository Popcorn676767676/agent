import { it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { canonical } from "../shared/canonical";
import { classifyPending } from "../server/recovery";
import { signerApp } from "../server/signing-service";
import { openDb, migrate } from "../server/db";
import { parseManifest, FACTORY, HOOK, POOL_MANAGER } from "../server/pons";
it("rejects ambiguous verification flags and mismatched execution addresses", () => {
  const address = "0x0000000000000000000000000000000000000001";
  const pin = (address: string) => ({
    address,
    codeHash: "0x" + "a".repeat(64),
  });
  const manifest = {
    chainId: 4663,
    walletFactory: address,
    v4Executor: address,
    operator: address,
    reviewed: false,
    forkTestsPassed: false,
    testnetTestsPassed: false,
    sourceReviewId: "",
    contracts: {
      factory: pin(FACTORY),
      hook: pin(HOOK),
      poolManager: pin(POOL_MANAGER),
      walletFactory: pin(address),
      v4Executor: pin(address),
      quoter: pin(address),
    },
  };
  expect(parseManifest(manifest).reviewed).toBe(false);
  expect(() => parseManifest({ ...manifest, reviewed: "false" })).toThrow();
  expect(() => parseManifest({ ...manifest, v4Executor: HOOK })).toThrow(
    "mismatch",
  );
  expect(() => parseManifest({ ...manifest, contracts: {} })).toThrow();
});
it("canonical config fingerprints survive PostgreSQL JSONB key ordering", () =>
  expect(canonical({ b: 2, a: { d: 3, c: 4 } })).toBe(
    canonical({ a: { c: 4, d: 3 }, b: 2 }),
  ));
it("classifies delayed, expired and replaced transactions without nonce reuse", () => {
  expect(classifyPending(7, 7, 100, 200)).toBe("pending");
  expect(classifyPending(7, 7, 201, 200)).toBe("expired");
  expect(classifyPending(7, 8, 100, 200)).toBe("replaced_review");
});
it("has no neural model dependency", async () => {
  const p = JSON.parse(await readFile("package.json", "utf8"));
  expect(
    Object.keys(p.dependencies).some((x) =>
      /openai|anthropic|transformers|langchain|ollama|tensorflow/.test(x),
    ),
  ).toBe(false);
});
it("restricted signer rejects unauthenticated calls and refuses enablement by request body", async () => {
  const db = await openDb();
  await migrate(db);
  let signed = 0;
  const app = await signerApp(
    db,
    async () => {
      signed++;
      return "0x00";
    },
    "0x0000000000000000000000000000000000000001",
    "x".repeat(32),
  );
  expect(
    (await app.inject({ method: "POST", url: "/v1/sign", payload: {} }))
      .statusCode,
  ).toBe(401);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/v1/sign",
        headers: { authorization: "Bearer " + "x".repeat(32) },
        payload: { LIVE_TRADING_ENABLED: true },
      })
    ).statusCode,
  ).toBe(400);
  expect(signed).toBe(0);
  await app.close();
  await db.close();
});
