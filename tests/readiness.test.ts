import { SELF_FUNDED_REVIEW_ID } from "../server/auto-wallet";
import { AGENT_ENTRY_POINT } from "../shared/self-funded";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import * as pons from "../server/pons";
import { readiness } from "../server/readiness";
import { observeSigner } from "../server/signer-health";
import { openDb, migrate, heartbeat, type DB } from "../server/db";
let db: DB;
// Synthetic verified fixture exists in this isolated test only, never a deployment manifest.
const operator = "0x0000000000000000000000000000000000000001";
const identity = {
  chainId: 4663,
  operator,
  signingEnabled: true,
  selfFundedSigning: true,
};
beforeEach(async () => {
  db = await openDb();
  await migrate(db);
  vi.stubEnv("AGENT_BUNDLER_URL", "https://bundler.test");
  vi.stubEnv("PONS_RPC_URL", "https://rpc.test");
  vi.stubEnv("PONS_START_BLOCK", "123");
  vi.stubEnv("DATABASE_URL", "postgres://test:test@db/test");
  vi.stubEnv("LIVE_TRADING_ENABLED", "true");
  vi.stubEnv("SIGNER_URL", "");
  vi.stubEnv("SIGNER_AUTH_TOKEN", "");
  vi.spyOn(pons, "loadManifest").mockResolvedValue({
    chainId: identity.chainId,
    reviewed: true,
    selfFundedWalletReviewId: SELF_FUNDED_REVIEW_ID,
    sourceReviewId: "isolated-test-only",
    forkTestsPassed: true,
    testnetTestsPassed: true,
    operator,
    contracts: {
      entryPoint: { address: AGENT_ENTRY_POINT },
      factory: { address: pons.FACTORY },
      hook: { address: pons.HOOK },
      walletFactory: {},
      v4Executor: {},
      quoter: {},
      poolManager: {},
    },
  } as any);
  vi.spyOn(pons.PonsAdapter.prototype, "verify").mockResolvedValue(undefined);
});
afterEach(async () => {
  await db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it.each(["live-window", "recording-window"])("requires fresh %s coverage but never depends on the operator fee reserve", async (mode) => {
  vi.stubEnv("MARKET_DATA_MODE", mode);
  const prefix = mode === "recording-window" ? "recording_" : "live_";
  let balance = 1n;
  vi.spyOn(pons, "rpcClient").mockReturnValue({
    getBalance: async () => balance,
  } as any);
  for (const service of ["worker", "indexer"])
    await heartbeat(db, service, true, "Healthy");
  await heartbeat(db, "signer", true, JSON.stringify(identity));
  expect((await readiness(db)).blockers).toContain(
    "Current market coverage is not synchronized",
  );
  await db.query(`INSERT INTO ${prefix}chain_blocks VALUES(1,'block',$1)`, [
    Math.floor(Date.now() / 1000) - 5,
  ]);
  await db.query(`INSERT INTO ${prefix}checkpoints VALUES('pons',1,'block')`);
  expect((await readiness(db)).ready).toBe(true);
  balance = 0n;
  expect((await readiness(db)).ready).toBe(true);
  balance = 1n;
  await db.query(`UPDATE ${prefix}chain_blocks SET timestamp=$1`, [
    Math.floor(Date.now() / 1000) - 100,
  ]);
  expect((await readiness(db)).blockers).toContain(
    "Current market coverage is not synchronized",
  );
});
it("uses signer observations in the API without copying private credentials to it", async () => {
  for (const service of ["worker", "indexer"])
    await heartbeat(db, service, true, "Healthy");
  await heartbeat(db, "signer", true, JSON.stringify(identity));
  expect((await readiness(db)).ready).toBe(true);
  expect((await readiness()).blockers).toContain(
    "Restricted signing service is not configured",
  );
  await db.query(
    "UPDATE heartbeats SET updated_at=now()-interval '2 minutes' WHERE service='signer'",
  );
  expect((await readiness(db)).ready).toBe(false);
});
it("lets the worker recover its own heartbeat while preserving indexer and signer gates", async () => {
  await heartbeat(db, "signer", true, JSON.stringify(identity));
  await heartbeat(db, "indexer", true, "Healthy");
  await heartbeat(db, "worker", false, "Temporary outage");
  expect((await readiness(db)).ready).toBe(false);
  expect((await readiness(db, { checkWorker: false })).ready).toBe(true);
  await heartbeat(db, "indexer", false, "Offline");
  expect((await readiness(db, { checkWorker: false })).ready).toBe(false);
  await heartbeat(db, "indexer", true, "Healthy");
  await heartbeat(db, "signer", false, "Offline");
  expect((await readiness(db, { checkWorker: false })).ready).toBe(false);
});
it("allows verified wallet setup independently of signing and rejects mismatched operator evidence", async () => {
  vi.stubEnv("LIVE_TRADING_ENABLED", "false");
  const result = await readiness(db);
  expect(result.walletSetupReady).toBe(true);
  expect(result.ready).toBe(false);
  await heartbeat(
    db,
    "signer",
    true,
    JSON.stringify({ ...identity, operator: pons.HOOK }),
  );
  expect((await readiness(db)).blockers).toContain(
    "Restricted signer is not verified and ready",
  );
});
it("records only a validated signer identity and redacts remote errors", async () => {
  vi.stubEnv("SIGNER_URL", "https://signer.test");
  vi.stubEnv("SIGNER_AUTH_TOKEN", "test-token-".repeat(5));
  const request = vi.fn().mockResolvedValue(Response.json(identity));
  expect(await observeSigner(db, request)).toBe(true);
  expect(request.mock.calls[0][1].redirect).toBe("error");
  expect(
    (await db.query("SELECT ok FROM heartbeats WHERE service='signer'")).rows[0]
      .ok,
  ).toBe(true);
  request.mockRejectedValue(new Error("private provider token"));
  expect(await observeSigner(db, request)).toBe(false);
  const observation = (
    await db.query("SELECT * FROM heartbeats WHERE service='signer'")
  ).rows[0];
  expect(observation.ok).toBe(false);
  expect(observation.message).not.toContain("private provider token");
});
