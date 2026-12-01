import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  createPublicClient,
  encodeDeployData,
  formatEther,
  getContractAddress,
  http,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { entryPoint07Address } from "viem/account-abstraction";
import {
  ELYSIUM_CHAIN_HEX,
  ELYSIUM_CHAIN_ID,
  ELYSIUM_RPC,
  MONTRA_POOL_MANAGER,
  MONTRA_REGISTRY,
} from "../shared/network";
import { ELYSIUM_LAUNCH_OWNER } from "../shared/verification-policy";
import { montraDeployment, readMontraPool } from "../server/montra";
import { validateBundle, type LaunchBundle } from "../src/launch-controller";
import { compile } from "./compile-contracts";

// This prepares contract creation from public state. Only the owner wallet
// can submit either transaction. The package does not authorize trading.
const owner = ELYSIUM_LAUNCH_OWNER;
const rpc = process.env.ELYSIUM_LAUNCH_RPC_URL || ELYSIUM_RPC;
const client = createPublicClient({
  transport: http(rpc, { timeout: 15_000, retryCount: 1 }),
});
const evidence = JSON.parse(
  await readFile("artifacts/elysium-fork-evidence.json", "utf8"),
);
assert.equal(evidence.chainId, ELYSIUM_CHAIN_ID);
assert.equal(evidence.externalTransactionsSubmitted, false);
const forkBlock = await client.getBlock({
  blockNumber: BigInt(evidence.blockNumber),
});
assert.equal(forkBlock.hash, evidence.blockHash, "Fork block hash changed");

const head = await client.getBlockNumber({ cacheTime: 0 });
assert(head >= 12n);
const blockNumber = head - 12n;
const block = await client.getBlock({ blockNumber });
const { factory, lens, router } = await montraDeployment(client, blockNumber);
const { key } = await readMontraPool(client, evidence.token, blockNumber);
const dependencies = {
  registry: MONTRA_REGISTRY,
  factory,
  lens,
  router,
  hook: key.hooks,
  poolManager: MONTRA_POOL_MANAGER,
  entryPoint: entryPoint07Address,
} as const;
const upstream: LaunchBundle["upstream"] = {};
for (const [name, address] of Object.entries(dependencies)) {
  const code = await client.getCode({ address, blockNumber });
  assert(code && code !== "0x", `Missing ${name} runtime`);
  upstream[name] = { address, runtimeCodeHash: keccak256(code) };
}
for (const name of ["lens", "router", "hook"] as const) {
  assert.equal(
    upstream[name].address.toLowerCase(),
    evidence.upstream[name].address.toLowerCase(),
  );
  assert.equal(
    upstream[name].runtimeCodeHash,
    evidence.upstream[name].runtimeCodeHash,
  );
}

const compiled = await compile();
const nonce = await client.getTransactionCount({
  address: owner,
  blockTag: "latest",
});
assert.equal(
  await client.getTransactionCount({ address: owner, blockTag: "pending" }),
  nonce,
  "Owner wallet has a pending transaction",
);
const gasPrice = await client.getGasPrice();
assert(gasPrice > 0n);
const executor = getContractAddress({ from: owner, nonce: BigInt(nonce) });
const contracts = [
  ["MontraExecution.sol", "MontraExecution", [lens, router, key.hooks]],
  [
    "AgentWallet.sol",
    "AgentWalletFactory",
    [executor, executor, ELYSIUM_CHAIN_ID],
  ],
] as const;
const requests: LaunchBundle["requests"] = [];
let maximumGasCost = 0n;
for (const [index, [file, name, args]] of contracts.entries()) {
  const currentNonce = nonce + index;
  const predictedAddress = getContractAddress({
    from: owner,
    nonce: BigInt(currentNonce),
  });
  assert.equal(
    (await client.getCode({ address: predictedAddress, blockTag: "latest" })) ??
      "0x",
    "0x",
    "Deployment address already has code",
  );
  const artifact = compiled[file][name];
  const bytecode: Hex = `0x${artifact.evm.bytecode.object}`;
  assert.equal(
    keccak256(bytecode),
    evidence.creationHashes[name],
    `Stale fork evidence for ${name}`,
  );
  const data = encodeDeployData({
    abi: artifact.abi,
    bytecode,
    args: [...args],
  });
  const call = { account: owner as Address, data, value: 0n };
  const simulation = await client.call({ ...call, blockNumber });
  assert(
    simulation.data && simulation.data !== "0x",
    `No simulated runtime for ${name}`,
  );
  const gas = ((await client.estimateGas(call)) * 120n + 99n) / 100n;
  maximumGasCost += gas * gasPrice * 2n;
  requests.push({
    name,
    predictedAddress,
    calldataHash: keccak256(data),
    expectedRuntimeCodeHash: keccak256(simulation.data),
    transaction: {
      from: owner,
      chainId: ELYSIUM_CHAIN_HEX,
      nonce: toHex(currentNonce),
      value: "0x0",
      data,
      gas: toHex(gas),
      gasPrice: toHex(gasPrice * 2n),
    },
  });
}
assert.equal((await client.getBlock({ blockNumber })).hash, block.hash);
assert.equal(
  await client.getTransactionCount({ address: owner, blockTag: "pending" }),
  nonce,
);
assert(
  (await client.getBalance({ address: owner })) >= maximumGasCost,
  "Owner HYPE balance is too low",
);
const payload = {
  owner,
  chainId: ELYSIUM_CHAIN_ID,
  readyToSign: true,
  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  notice:
    "Two contract creations. The only cost is the Elysium network fee. Trade authorization and funding are separate.",
  maximumGasCostWei: maximumGasCost.toString(),
  upstream,
  requests,
  forkEvidence: {
    blockNumber: evidence.blockNumber,
    blockHash: evidence.blockHash,
  },
};
const bundle = {
  ...payload,
  bundleId: keccak256(toHex(JSON.stringify(payload))),
};
validateBundle(bundle);
await mkdir("artifacts", { recursive: true });
await writeFile(
  "artifacts/elysium-owner-launch.json",
  JSON.stringify(bundle, null, 2) + "\n",
);
console.log(
  `Prepared and validated two owner-signed deployments. Maximum estimated fees: ${formatEther(maximumGasCost)} HYPE.`,
);
