import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createPublicClient, http, keccak256 } from "viem";
import { FACTORY } from "../server/pons";

// Read-only discovery for the recorded non-proxy, non-redeploying PONS factory.
// Failure or unavailable history never falls back to starting at today's head.
let stage = "connection";
try {
  const url = new URL((await readFile("secrets/pons-rpc-url.txt", "utf8")).trim());
  if (url.protocol !== "https:" || url.username || url.password) throw new Error();
  const client = createPublicClient({ transport: http(url.toString(), { timeout: 15000, retryCount: 0 }) });
  if (await client.getChainId() !== 4663) throw new Error();
  const evidence = JSON.parse(await readFile("config/pons-evidence.json", "utf8"));
  const tip = await client.getBlockNumber();
  const codeAt = (blockNumber: bigint) => client.getCode({ address: FACTORY, blockNumber });
  const present = (code: string | undefined) => Boolean(code && code !== "0x");
  stage = "archive-binary-search";
  let low = 0n, high = tip, reads = 0;
  if (present(await codeAt(low)) || !present(await codeAt(high))) throw new Error();
  while (high - low > 1n) {
    if (++reads > 64) throw new Error();
    const middle = (low + high) / 2n;
    if (present(await codeAt(middle))) high = middle;
    else low = middle;
  }
  stage = "deployment-boundary";
  const before = await codeAt(high - 1n), after = await codeAt(high);
  if (present(before) || !after || keccak256(after) !== evidence.contracts.factory.runtimeCodeHash) throw new Error();
  const block = await client.getBlock({ blockNumber: high });
  const previous = await client.getBlock({ blockNumber: high - 1n });
  if (block.parentHash !== previous.hash) throw new Error();
  const report = {
    observedAt: new Date().toISOString(), chainId: 4663, factory: FACTORY,
    startBlock: high.toString(), blockHash: block.hash, previousBlockHash: previous.hash,
    previousBlockCodeAbsent: true, firstBlockCodeHash: keccak256(after),
    method: "Archive code-presence binary search; adjacent block boundary and recorded runtime hash verified. No creation receipt fetched.",
    transactionsSent: 0,
  };
  await mkdir("artifacts", { recursive: true });
  await writeFile("artifacts/factory-start.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error(`Factory start verification failed at ${stage}; start block remains unconfigured. Endpoint and credentials were not printed.`);
  process.exitCode = 1;
}
