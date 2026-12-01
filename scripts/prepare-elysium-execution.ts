import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { isAddress, keccak256, zeroAddress } from "viem";
import deployments from "../config/elysium-deployments.json";
import walletArtifact from "../config/self-funded-wallet.json";
import { requireSelfFundedReview, SELF_FUNDED_REVIEW_ID } from "../server/auto-wallet";
import { parseManifest, PonsAdapter, rpcClient } from "../server/pons";
import { liveRelease } from "../shared/live-release";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { validateBundle, type LaunchBundle } from "../src/launch-controller";
import { compile } from "./compile-contracts";

const operator = process.argv[2];
const url = process.env.ELYSIUM_LAUNCH_RPC_URL;
assert(operator && isAddress(operator) && operator !== zeroAddress && url,
  "Provide the dedicated signer's public address and ELYSIUM_LAUNCH_RPC_URL");
assert.notEqual(operator.toLowerCase(), deployments.owner.toLowerCase());
const bundle: LaunchBundle = JSON.parse(await readFile("artifacts/elysium-owner-launch.json", "utf8"));
validateBundle(bundle);
assert.equal(bundle.bundleId, deployments.bundleId);

const reviewFile = "docs/elysium-mainnet.md";
const sourceHash = createHash("sha256").update(await readFile("contracts/MontraExecution.sol")).digest("hex");
assert((await readFile(reviewFile, "utf8")).includes(`sha256-${sourceHash}`), "Montra implementation review must match source");
const walletHash = createHash("sha256").update(await readFile("contracts/SelfFundedAgentWallet.sol")).digest("hex");
assert.equal(walletHash, walletArtifact.sourceSha256, "Wallet implementation must match the reviewed artifact");

const evidence = JSON.parse(await readFile("artifacts/elysium-fork-evidence.json", "utf8"));
assert.equal(evidence.chainId, ELYSIUM_CHAIN_ID);
assert.equal(evidence.agentCyclePassed, true);
assert.equal(evidence.externalTransactionsSubmitted, false);
const rpc = rpcClient(url);
assert.equal(await rpc.getChainId(), ELYSIUM_CHAIN_ID);
assert.equal((await rpc.getBlock({ blockNumber: BigInt(evidence.blockNumber) })).hash, evidence.blockHash);
assert.equal((await rpc.getBlock({ blockNumber: BigInt(deployments.blockNumber) })).hash, deployments.blockHash);

const compiled = await compile();
for (const [file, name, request] of [
  ["MontraExecution.sol", "MontraExecution", bundle.requests[0]],
  ["AgentWallet.sol", "AgentWalletFactory", bundle.requests[1]],
  ["SelfFundedAgentWallet.sol", "SelfFundedAgentWallet", undefined],
] as const) {
  const bytecode = `0x${compiled[file][name].evm.bytecode.object}` as const;
  assert.equal(keccak256(bytecode), evidence.creationHashes[name], `Fork artifact changed for ${name}`);
  assert(request ? request.transaction.data.startsWith(bytecode) : walletArtifact.bytecode === bytecode);
}
function identity(record: { address: string; runtimeCodeHash: string }) {
  return { address: record.address, codeHash: record.runtimeCodeHash };
}
for (const key of ["lens", "router", "hook"]) {
  assert.deepEqual(bundle.upstream[key], evidence.upstream[key]);
}
const [executor, walletFactory] = deployments.contracts;
for (const [index, contract] of deployments.contracts.entries()) {
  assert.equal(contract.address, bundle.requests[index].predictedAddress);
  assert.equal(contract.runtimeCodeHash, bundle.requests[index].expectedRuntimeCodeHash);
}
const manifest = parseManifest({
  chainId: ELYSIUM_CHAIN_ID,
  operator,
  walletFactory: walletFactory.address,
  v4Executor: executor.address,
  reviewed: true,
  forkTestsPassed: true,
  testnetTestsPassed: false,
  mainnetDirectApproval: {
    owner: bundle.owner,
    reference: "docs/elysium-mainnet.md#owner-decision",
    publicTestnetOmitted: true,
  },
  sourceReviewId: `${reviewFile}#montra-execution-implementation-review`,
  selfFundedWalletReviewId: SELF_FUNDED_REVIEW_ID,
  contracts: {
    factory: identity(executor),
    v4Executor: identity(executor),
    quoter: identity(executor),
    walletFactory: identity(walletFactory),
    montraRegistry: identity(bundle.upstream.registry),
    montraFactory: identity(bundle.upstream.factory),
    montraLens: identity(bundle.upstream.lens),
    montraRouter: identity(bundle.upstream.router),
    hook: identity(bundle.upstream.hook),
    poolManager: identity(bundle.upstream.poolManager),
    entryPoint: identity(bundle.upstream.entryPoint),
  },
});
requireSelfFundedReview(manifest);
const json = JSON.stringify(manifest, null, 2);
assert(liveRelease({ EXECUTION_MODE: "live", VERIFIED_MANIFEST_JSON: json }));
await new PonsAdapter(rpc).verify(manifest);
await writeFile("artifacts/verified-elysium-execution.json", json + "\n");
console.log("Verified Elysium contract identities and local fork evidence. Prepared the execution manifest.");
