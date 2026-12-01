// Mainnet READS only. Fresh in-memory DB, no signer, keys or background worker.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const profile = JSON.parse(
  readFileSync("config/free-recording-rpc.json", "utf8"),
);
for (const name of [
  "DATABASE_URL",
  "DB_BACKEND",
  "D1_URL",
  "D1_AUTH_TOKEN",
  "SIGNER_URL",
  "SIGNER_AUTH_TOKEN",
  "OPERATOR_PRIVATE_KEY",
  "OPERATOR_KEY_FILE",
  "VERIFIED_MANIFEST_JSON",
])
  delete process.env[name];
Object.assign(process.env, profile, {
  NODE_ENV: "test",
  LIVE_TRADING_ENABLED: "false",
  BACKGROUND_ENABLED: "false",
  MARKET_DATA_MODE: "live-window",
  PONS_START_BLOCK: "26841846",
  VERIFIED_MANIFEST_PATH: "artifacts/verified-self-funded-v4-manifest.json",
});
const report: any = {
  at: new Date().toISOString(),
  externalTransactionsSubmitted: false,
  checks: [],
  requests: {},
};
const realFetch = globalThis.fetch;
const allowed = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_call",
  "eth_getBalance",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_supportedEntryPoints",
  "pimlico_getUserOperationGasPrice",
]);
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (
    ![profile.PONS_RPC_URL, profile.PONS_INDEX_RPC_URL, profile.AGENT_BUNDLER_URL].some(
      (endpoint) => new URL(endpoint).href === new URL(url).href,
    )
  )
    throw new Error("Unexpected external endpoint");
  const body = JSON.parse(
    init?.body
      ? String(init.body)
      : input instanceof Request
        ? await input.clone().text()
        : "null",
  );
  for (const request of Array.isArray(body) ? body : [body]) {
    if (!allowed.has(request.method))
      throw new Error("Read-only probe rejected RPC method");
    report.requests[request.method] =
      (report.requests[request.method] || 0) + 1;
  }
  return realFetch(input, init);
};
const { openDb, migrate } = await import("../server/db");
const { rpcClient, loadManifest, PonsAdapter } = await import("../server/pons");
const { readiness } = await import("../server/readiness");
const { historyRpcClient } = await import("../server/history-rpc");
const { indexLiveOnce, marketStore } = await import("../server/live-markets");
const { bundlerRpc, bundlerFees } = await import("../server/agent-bundler");
const { serviceFailure } = await import("../server/service-diagnostics");
const db = await openDb("");
try {
  report.stage = "migrate isolated DB";
  await migrate(db);
  report.stage = "load manifest";
  const manifest = await loadManifest();
  assert(manifest);
  report.stage = "verify contracts";
  await new PonsAdapter(rpcClient()).verify(manifest);
  report.checks.push("chain and seven deployment code hashes verified");
  const health = await readiness(db);
  assert.equal(health.walletSetupReady, true);
  assert.equal(health.ready, false);
  report.walletSetupReady = health.walletSetupReady;
  report.localTradingDisabled = true;
  report.checks.push(
    "real wallet readiness checks pass; signing remains disabled",
  );
  assert.equal(await bundlerRpc("eth_chainId", []), "0x1237");
  const entryPoints = await bundlerRpc("eth_supportedEntryPoints", []);
  assert(
    entryPoints.some(
      (a: string) =>
        a.toLowerCase() === manifest.contracts.entryPoint.address.toLowerCase(),
    ),
  );
  const fees = await bundlerFees();
  assert(fees.maxFeePerGas > 0n);
  report.checks.push(
    "Pimlico chain, EntryPoint and application fee adapter verified",
  );
  const history = historyRpcClient(
    profile.PONS_INDEX_RPC_URL,
    true,
    profile.PONS_RPC_URL,
  );
  report.indexRounds = [];
  for (let i = 0; i < 5; i++) {
    const started = Date.now();
    const progress = await indexLiveOnce(db, history, 12n, 10000n, 200n);
    const cp = (
      await marketStore(db).query(
        "SELECT b.timestamp,c.block_number FROM checkpoints c JOIN chain_blocks b ON b.number=c.block_number WHERE c.name='pons'",
      )
    ).rows[0];
    const age = Date.now() / 1000 - Number(cp.timestamp);
    report.indexRounds.push({
      round: i + 1,
      durationMs: Date.now() - started,
      block: Number(cp.block_number),
      ageSeconds: Math.round(age),
      caughtUp: progress?.caughtUp,
    });
    console.log(JSON.stringify(report.indexRounds.at(-1)));
  }
  assert(
    report.indexRounds.at(-1).ageSeconds < 60,
    "Indexer failed to keep a fresh confirmed checkpoint",
  );
  report.checks.push(
    "five actual indexer passes; final confirmed checkpoint under 60 seconds old",
  );
  assert.equal(
    Number(
      (await db.query("SELECT COUNT(*) AS count FROM agents")).rows[0].count,
    ),
    0,
  );
  report.success = true;
  report.stage = "complete";
} catch (error) {
  report.success = false;
  report.failure = serviceFailure(error);
  if (error instanceof assert.AssertionError) report.assertion = error.message;
  report.errorType = error instanceof Error ? error.name : typeof error;
  if (
    report.requests &&
    Object.keys(report.requests).length === 0 &&
    error instanceof Error
  )
    report.localError = error.message
      .replace(/https?:\/\/\S+/g, "[endpoint]")
      .slice(0, 500);
  process.exitCode = 1;
} finally {
  await db.close();
  globalThis.fetch = realFetch;
  writeFileSync(
    "artifacts/free-recording-local-check.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}
