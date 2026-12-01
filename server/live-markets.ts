import type { DB } from "./db";
import type { PublicClient } from "viem";
import { indexOnce } from "./indexer";
import { ELYSIUM_CHAIN_ID } from "../shared/network";

const tables =
  /\b(chain_blocks|chain_events|transfers|markets|market_samples|checkpoints)\b/g;
// Live data has its own contiguous coverage. Never mix an incomplete archive
// with current events or describe archival data as fully synchronized.
export function liveMarketStore(db: DB): DB {
  return scopedMarketStore(db, "live_");
}
export function recordingMarketStore(db: DB): DB {
  return scopedMarketStore(db, "recording_");
}
export function currentWindowMode() {
  return ["live-window", "recording-window"].includes(process.env.MARKET_DATA_MODE || "");
}
function scopedMarketStore(db: DB, prefix: "live_" | "recording_"): DB {
  return {
    kind: db.kind,
    query: (sql, params) => db.query(sql.replace(tables, prefix + "$1"), params),
    transaction: (fn, options) =>
      db.transaction(
        (tx) => fn(scopedMarketStore(tx, prefix)),
        options?.checkpoint
          ? {
              ...options,
              checkpoint: { ...options.checkpoint, table: prefix === "live_" ? "live_checkpoints" : "recording_checkpoints" },
            }
          : options,
      ),
    close: () => db.close(),
  };
}
export function marketStore(db: DB) {
  return process.env.MARKET_DATA_MODE === "recording-window"
    ? recordingMarketStore(db)
    : process.env.MARKET_DATA_MODE === "live-window"
    ? liveMarketStore(db)
    : db;
}
export async function indexLiveOnce(
  db: DB,
  client: PublicClient,
  confirmations = 12n,
  maxLogBlocks = 1000n,
  batchBlocks = 1000n,
  store: DB = liveMarketStore(db),
  headerLimit?: number,
  filterLimit?: number,
  headerBatchSize?: number,
) {
  const live = store;
  const chainId = await client.getChainId();
  if (chainId !== 4663 && chainId !== ELYSIUM_CHAIN_ID)
    throw new Error("Live RPC chain mismatch");
  let coverage = (
    await live.query("SELECT * FROM checkpoints WHERE name='coverage-start'")
  ).rows[0];
  if (!coverage) {
    const head = await client.getBlockNumber();
    if (head < confirmations + 1000n)
      throw new Error("Live chain head unavailable");
    const start = head - confirmations - 1000n;
    const block = await client.getBlock({ blockNumber: start });
    // Fix the coverage boundary once. Restarts must resume the checkpoint,
    // never skip an outage by moving the start to a newer head.
    await live.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO checkpoints(name,block_number,block_hash) VALUES('coverage-start',$1,$2) ON CONFLICT DO NOTHING",
        [start.toString(), block.hash],
      );
    });
    coverage = (
      await live.query("SELECT * FROM checkpoints WHERE name='coverage-start'")
    ).rows[0];
  }
  const anchor = await client.getBlock({
    blockNumber: BigInt(coverage.block_number),
  });
  if (anchor.hash !== coverage.block_hash)
    throw new Error(
      "Live coverage anchor reorganized; explicit rebuild required",
    );
  const checkpoint = (
    await live.query("SELECT block_number FROM checkpoints WHERE name='pons'")
  ).rows[0];
  const lag =
    (await client.getBlockNumber()) -
    BigInt(checkpoint?.block_number ?? coverage.block_number) -
    confirmations;
  // Read through the current safe head when it fits in the bounded window.
  // Capping a near-head lag of 201..400 blocks at 200 leaves an avoidable
  // backlog before the time spent fetching and committing this batch.
  const window = headerLimit === undefined && lag > batchBlocks
    ? (lag < 1000n ? lag : 1000n)
    : batchBlocks;
  return indexOnce(
    live,
    client,
    BigInt(coverage.block_number),
    confirmations,
    maxLogBlocks,
    window,
    headerLimit,
    filterLimit,
    headerBatchSize,
  );
}

export async function completeTransferHistory(db: DB, launchedAt: number) {
  const coverage = (
    await db.query("SELECT * FROM checkpoints WHERE name='coverage-start'")
  ).rows[0];
  if (!coverage) return !currentWindowMode();
  const block = (
    await db.query("SELECT timestamp FROM chain_blocks WHERE number=$1", [
      coverage.block_number,
    ])
  ).rows[0];
  // Equality does not prove birth in a covered block (multiple blocks may share
  // timestamps). Require strictly later launch time before measuring a cohort.
  return Boolean(block && launchedAt > Number(block.timestamp));
}
