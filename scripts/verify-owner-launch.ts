import { readFile, writeFile } from "node:fs/promises";
import { createPublicClient, http, keccak256, type Hex } from "viem";
import { validateBundle, type LaunchBundle } from "../src/launch-controller";
import { parseManifest } from "../server/pons";
import { LAUNCH_OWNER } from "../shared/verification-policy";

// Read-only receipt verification. Never activates a signer or submits a transaction.
let stage = "deployment hashes";
try {
  const hashes = process.argv.slice(2);
  if (hashes.length !== 3 || hashes.some((h) => !/^0x[0-9a-fA-F]{64}$/.test(h)))
    throw new Error(
      "Pass the three confirmed deployment transaction hashes in order",
    );
  const bundle: LaunchBundle = JSON.parse(
    await readFile("artifacts/owner-launch.json", "utf8"),
  );
  validateBundle(bundle);
  const client = createPublicClient({
    transport: http(
      (await readFile("secrets/pons-rpc-url.txt", "utf8")).trim(),
      { retryCount: 0, timeout: 20000 },
    ),
  });
  stage = "chain identity";
  if ((await client.getChainId()) !== 4663) throw new Error();
  const head = await client.getBlockNumber();
  for (const upstream of Object.values(bundle.upstream)) {
    const code = await client.getCode({ address: upstream.address as Hex });
    if (!code || keccak256(code) !== upstream.runtimeCodeHash)
      throw new Error();
  }
  const receipts = [];
  for (let i = 0; i < 3; i++) {
    stage = `deployment ${i + 1}`;
    const step = bundle.requests[i];
    const hash = hashes[i] as Hex;
    const tx = await client.getTransaction({ hash });
    const receipt = await client.getTransactionReceipt({ hash });
    if (
      tx.from.toLowerCase() !== LAUNCH_OWNER.toLowerCase() ||
      tx.to !== null ||
      tx.value !== 0n ||
      tx.nonce !== Number(step.transaction.nonce) ||
      keccak256(tx.input) !== step.calldataHash ||
      receipt.status !== "success" ||
      receipt.contractAddress?.toLowerCase() !==
        step.predictedAddress.toLowerCase() ||
      head < receipt.blockNumber + 12n ||
      (await client.getBlock({ blockNumber: receipt.blockNumber })).hash !==
        receipt.blockHash
    )
      throw new Error();
    const code = await client.getCode({
      address: receipt.contractAddress!,
      blockNumber: head - 12n,
    });
    if (!code || keccak256(code) !== step.expectedRuntimeCodeHash)
      throw new Error();
    receipts.push({
      hash,
      address: receipt.contractAddress,
      block: receipt.blockNumber.toString(),
      blockHash: receipt.blockHash,
    });
  }
  stage = "manifest";
  const operator = JSON.parse(
    await readFile("artifacts/operator-identity.json", "utf8"),
  );
  const upstream = bundle.upstream;
  const identity = (i: number) => ({
    address: bundle.requests[i].predictedAddress,
    codeHash: bundle.requests[i].expectedRuntimeCodeHash,
  });
  const manifest = parseManifest({
    chainId: 4663,
    operator: operator.address,
    walletFactory: bundle.requests[2].predictedAddress,
    v4Executor: bundle.requests[0].predictedAddress,
    reviewed: true,
    forkTestsPassed: true,
    testnetTestsPassed: false,
    mainnetDirectApproval: {
      owner: LAUNCH_OWNER,
      reference: "docs/mainnet-launch.md#owner-decision",
      publicTestnetOmitted: true,
    },
    sourceReviewId:
      "docs/mainnet-contract-review.md (implementation review; not independent audit)",
    contracts: {
      factory: {
        address: upstream.factory.address,
        codeHash: upstream.factory.runtimeCodeHash,
      },
      hook: {
        address: upstream.memeHook.address,
        codeHash: upstream.memeHook.runtimeCodeHash,
      },
      poolManager: {
        address: upstream.poolManager.address,
        codeHash: upstream.poolManager.runtimeCodeHash,
      },
      v4Executor: identity(0),
      quoter: identity(1),
      walletFactory: identity(2),
    },
  });
  await writeFile(
    "artifacts/verified-mainnet-manifest.json",
    JSON.stringify(manifest, null, 2),
  );
  await writeFile(
    "artifacts/verified-owner-deployments.json",
    JSON.stringify(
      {
        observedAt: new Date().toISOString(),
        bundleId: bundle.bundleId,
        receipts,
        liveSigningEnabled: false,
      },
      null,
      2,
    ),
  );
  console.log(
    "Three owner deployments verified. Manifest prepared locally. Signer remains disabled; no funds or permissions changed.",
  );
} catch {
  console.error(
    `Mainnet receipt verification failed at ${stage}. No configuration changed or transaction sent.`,
  );
  process.exitCode = 1;
}
