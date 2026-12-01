import { readFile } from "node:fs/promises";
import { createPublicClient, http, isAddress, keccak256, type Address } from "viem";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { validateBundle, type LaunchBundle } from "../src/launch-controller";

const [file, rpc] = process.argv.slice(2);
if (!file || !rpc) throw new Error("Usage: verify-elysium-owner-launch <package.json> <read-only RPC URL>");

const bundle: LaunchBundle = JSON.parse(await readFile(file, "utf8"));
validateBundle(bundle);
if (bundle.chainId !== ELYSIUM_CHAIN_ID) throw new Error("Elysium package required");

const client = createPublicClient({ transport: http(rpc, { timeout: 15000 }) });
if (await client.getChainId() !== ELYSIUM_CHAIN_ID) throw new Error("Unexpected RPC chain");
const confirmations = 12n;
const head = await client.getBlockNumber();
if (head < confirmations) throw new Error("No confirmed block available");
const blockNumber = head - confirmations;
const before = await client.getBlock({ blockNumber });

const contracts = bundle.requests.map((step) => ({
  name: step.name,
  address: step.predictedAddress,
  runtimeCodeHash: step.expectedRuntimeCodeHash,
}));
for (const record of [...Object.values(bundle.upstream), ...contracts]) {
  if (!isAddress(record.address)) throw new Error(`Invalid address ${record.address}`);
  const address: Address = record.address;
  const code = await client.getCode({ address, blockNumber });
  if (!code || keccak256(code) !== record.runtimeCodeHash) {
    throw new Error(`Runtime code mismatch at ${address} in block ${blockNumber}`);
  }
}

const after = await client.getBlock({ blockNumber });
if (!before.hash || before.hash !== after.hash) throw new Error("Verification block changed");
console.log(JSON.stringify({
  chainId: bundle.chainId,
  owner: bundle.owner,
  bundleId: bundle.bundleId,
  blockNumber: blockNumber.toString(),
  blockHash: after.hash,
  confirmations: Number(confirmations),
  contracts,
}, null, 2));
