import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createPublicClient, http, keccak256, type Address } from "viem";
import { logsInRanges } from "../server/rpc-logs";

let stage = "connection-file";
try {
  const url = new URL((await readFile("secrets/pons-rpc-url.txt", "utf8")).trim());
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error();
  const client = createPublicClient({ transport: http(url.toString(), { timeout: 15000, retryCount: 0 }) });
  const evidence = JSON.parse(await readFile("config/pons-evidence.json", "utf8"));
  const fork = JSON.parse(await readFile("docs/fork-cancun-result.json", "utf8"));
  stage = "chain-identity";
  const chainId = await client.getChainId();
  if (chainId !== 4663) {
    console.error(`Wrong network: received chain ID ${chainId}; expected Robinhood Mainnet 4663.`);
    process.exitCode = 1;
  } else {
    stage = "current-contract-identities";
    const tip = await client.getBlock();
    const checks: Record<string, boolean> = {};
    for (const name of ["factory", "memeHook", "poolManager"]) {
      const item = evidence.contracts[name];
      const code = await client.getCode({ address: item.address as Address, blockNumber: tip.number });
      checks[name] = Boolean(code && code !== "0x" && keccak256(code) === item.runtimeCodeHash);
      if (!checks[name]) throw new Error();
    }
    stage = "archive-check";
    let archive = false;
    try {
      const block = await client.getBlock({ blockNumber: BigInt(fork.forkBlock) });
      const code = await client.getCode({ address: evidence.contracts.factory.address, blockNumber: BigInt(fork.forkBlock) });
      archive = block.hash === fork.forkBlockHash && Boolean(code && keccak256(code) === evidence.contracts.factory.runtimeCodeHash);
    } catch { /* Record failed archive capability without disclosing provider credentials. */ }
    const logWindows: Record<string, boolean> = {};
    for (const size of [1n, 10n, 100n]) {
      try {
        await client.getLogs({ address: evidence.contracts.factory.address, fromBlock: tip.number - size + 1n, toBlock: tip.number });
        logWindows[size.toString()] = true;
      } catch { logWindows[size.toString()] = false; }
    }
    const report = {
      observedAt: new Date().toISOString(), chainId, blockNumber: tip.number.toString(),
      blockHash: tip.hash, contractIdentities: checks, archiveSamplePassed: archive,
      archiveSampleBlock: fork.forkBlock, logWindows, credentialsPrinted: false,
      transactionsSent: 0, tradingEnabled: false,
      note: "A small read-only probe does not certify full backfill, quotas or production uptime.",
    };
    stage = "bounded-log-transport";
    await logsInRanges(client, { address: evidence.contracts.factory.address, fromBlock: tip.number - 99n, toBlock: tip.number }, 10n);
    Object.assign(report, { bounded100BlockReadPassed: true });
    await mkdir("artifacts", { recursive: true });
    await writeFile("artifacts/execution-rpc.json", JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (!archive || !logWindows["1"]) process.exitCode = 1;
  }
} catch {
  console.error(`RPC check failed at ${stage}. No endpoint, key or raw provider error was printed.`);
  process.exitCode = 1;
}
