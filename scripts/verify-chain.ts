import "dotenv/config";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createPublicClient, http, keccak256, type Address } from "viem";
const evidence = JSON.parse(
  await readFile("config/pons-evidence.json", "utf8"),
);
const client = createPublicClient({
  transport: http(process.env.PONS_RPC_URL || evidence.network.rpc, {
    timeout: 15000,
    retryCount: 1,
  }),
});
if ((await client.getChainId()) !== 4663) throw new Error("Wrong network");
const block = await client.getBlock();
const contracts: Record<string, unknown> = {};
for (const [name, value] of Object.entries(evidence.contracts) as [
  string,
  any,
][]) {
  const code = await client.getCode({
    address: value.address as Address,
    blockNumber: block.number,
  });
  if (!code) throw new Error(`${name}: no bytecode`);
  const codeHash = keccak256(code);
  contracts[name] = {
    address: value.address,
    codeHash,
    matchesRecorded: codeHash === value.runtimeCodeHash,
  };
  if (codeHash !== value.runtimeCodeHash)
    throw new Error(`${name}: bytecode changed since recorded evidence`);
}
await mkdir("artifacts", { recursive: true });
await writeFile(
  "artifacts/chain-verification.json",
  JSON.stringify(
    {
      observedAt: new Date().toISOString(),
      chainId: 4663,
      blockNumber: block.number.toString(),
      blockHash: block.hash,
      contracts,
      transactionsSent: 0,
    },
    null,
    2,
  ),
);
console.log(
  "Read-only identity check passed. Evidence written to artifacts/chain-verification.json. No transactions sent.",
);
