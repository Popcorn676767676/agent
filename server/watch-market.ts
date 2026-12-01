import {
  decodeEventLog,
  zeroAddress,
  type Address,
  type PublicClient,
  type Hex,
} from "viem";
import type { DB } from "./db";
import { FACTORY, factoryAbi } from "./pons";
import { marketStore, completeTransferHistory } from "./live-markets";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { montraDeployment, montraLaunches, readMontraPool } from "./montra";

async function tokenCreationBlock(
  client: PublicClient,
  token: Address,
  confirmedHead: bigint,
) {
  let low = 0n,
    high = confirmedHead;
  const hasCode = async (blockNumber: bigint) => {
    const code = await client.getCode({ address: token, blockNumber });
    return Boolean(code && code !== "0x");
  };
  if (!(await hasCode(high)))
    throw new Error("Token creation is not yet confirmed");
  // A matching canonical factory event is still required after finding the bytecode.
  while (low < high) {
    const middle = (low + high) / 2n;
    if (await hasCode(middle)) high = middle;
    else low = middle + 1n;
  }
  return low;
}

export async function launchTransactionFromRpc(client: PublicClient, token: Address) {
  const head = await client.getBlockNumber();
  if (head < 12n) throw new Error("Confirmed chain head unavailable");
  const creation = await tokenCreationBlock(client, token, head - 12n);
  const logs = await client.getContractEvents({
    address: FACTORY,
    abi: factoryAbi,
    eventName: "TokenLaunched",
    args: { token },
    fromBlock: creation,
    toBlock: creation,
    strict: true,
  });
  if (logs.length !== 1 || !logs[0].transactionHash)
    throw new Error("Token birth has no unique PONS factory launch");
  return logs[0].transactionHash;
}

// Explorer metadata supplies a candidate transaction hash only. The RPC receipt,
// factory event, canonical block and current registration prove provenance.
export async function watchMarket(
  db: DB,
  client: PublicClient,
  token: Address,
  request = fetch,
) {
  const store = marketStore(db);
  const existing = (
    await store.query<{ token: string; curve: string; launched_at: string | number; supported: boolean }>("SELECT * FROM markets WHERE token=$1", [
      token.toLowerCase(),
    ])
  ).rows[0];
  if (existing?.supported)
    return {
      ...existing,
      completeTransferHistory: await completeTransferHistory(
        store,
        Number(existing.launched_at),
      ),
    };
  const chain = await client.getChainId();
  if (chain === ELYSIUM_CHAIN_ID) {
    const head = await client.getBlockNumber();
    if (head < 12n) throw new Error("Confirmed chain head unavailable");
    const confirmed = head - 12n;
    const { factory } = await montraDeployment(client, confirmed);
    const creation = await tokenCreationBlock(client, token, confirmed);
    const { poolId } = await readMontraPool(client, token, confirmed);
    const logs = await montraLaunches(client, factory, creation, creation);
    const launch = logs.find((log) =>
      log.args.token.toLowerCase() === token.toLowerCase() && log.args.poolId === poolId,
    );
    const block = await client.getBlock({ blockNumber: creation });
    if (!launch || launch.blockHash !== block.hash || !launch.transactionHash)
      throw new Error("Token creation has no matching canonical Montra launch");
    return saveWatchTarget(store, token, zeroAddress, creation, block.timestamp, poolId);
  }
  if (chain !== 4663)
    throw new Error("Market RPC chain mismatch");
  const launch = await client.readContract({
    address: FACTORY,
    abi: factoryAbi,
    functionName: "getLaunchedToken",
    args: [token],
  });
  if (
    !launch.exists ||
    launch.token.toLowerCase() !== token.toLowerCase() ||
    launch.pairToken !== zeroAddress
  )
    throw new Error("This token is not a supported native-ETH PONS market");
  let hash: Hex | undefined;
  try {
    const response = await request(
      `https://robinhoodchain.blockscout.com/api/v2/addresses/${token}`,
      { signal: AbortSignal.timeout(5000), redirect: "error" },
    );
    if (response.ok) {
      const metadata = (await response.json()) as any;
      if (/^0x[0-9a-fA-F]{64}$/.test(metadata.creation_transaction_hash || ""))
        hash = metadata.creation_transaction_hash;
    } else await response.body?.cancel();
  } catch {
    /* Explorer availability must not gate RPC-verifiable discovery. */
  }
  hash ??= await launchTransactionFromRpc(client, token);
  const receipt = await client.getTransactionReceipt({ hash });
  const head = await client.getBlockNumber();
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (
    receipt.status !== "success" ||
    head < receipt.blockNumber + 12n ||
    block.hash !== receipt.blockHash
  )
    throw new Error("Token creation is not yet canonical and confirmed");
  const found = receipt.logs.some((log) => {
    if (log.address.toLowerCase() !== FACTORY.toLowerCase()) return false;
    try {
      const event = decodeEventLog({
        abi: factoryAbi,
        data: log.data,
        topics: log.topics,
      });
      return (
        event.eventName === "TokenLaunched" &&
        event.args.token.toLowerCase() === token.toLowerCase() &&
        event.args.curve.toLowerCase() === launch.curve.toLowerCase() &&
        event.args.pairToken === zeroAddress
      );
    } catch {
      return false;
    }
  });
  if (!found)
    throw new Error("Creation receipt has no matching PONS factory launch");
  return saveWatchTarget(store, token, launch.curve, receipt.blockNumber, block.timestamp);
}

async function saveWatchTarget(
  store: DB,
  token: Address,
  curve: Address,
  blockNumber: bigint,
  timestamp: bigint,
  poolId?: Hex,
) {
  const cp = (await store.query("SELECT * FROM checkpoints WHERE name='pons'"))
    .rows[0];
  if (!cp || BigInt(cp.block_number) < blockNumber)
    throw new Error(
      "Market discovery is catching up. Retry after the next confirmed block.",
    );
  const coverage = (
    await store.query("SELECT * FROM checkpoints WHERE name='coverage-start'")
  ).rows[0];
  if (coverage && blockNumber >= BigInt(coverage.block_number))
    throw new Error(
      "This recent launch must first be discovered by the confirmed live index",
    );
  await store.query(
    "INSERT INTO markets(token,curve,launched_at,supported,reason,pool_id) VALUES($1,$2,$3,true,$4,$5) ON CONFLICT DO NOTHING",
    [
      token.toLowerCase(),
      curve.toLowerCase(),
      timestamp.toString(),
      "Owner-selected market; older transfer history may be unavailable",
      poolId ?? null,
    ],
  );
  return {
    token: token.toLowerCase(),
    curve,
    launched_at: Number(timestamp),
    completeTransferHistory: await completeTransferHistory(
      store,
      Number(timestamp),
    ),
  };
}
