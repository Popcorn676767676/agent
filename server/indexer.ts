import {
  decodeEventLog,
  keccak256,
  encodeAbiParameters,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem";
import {
  FACTORY,
  factoryAbi,
  tokenAbi,
  POOL_MANAGER,
  HOOK,
  swapAbi,
} from "./pons";
import { type DB, json, heartbeat } from "./db";
import { logsInRanges } from "./rpc-logs";
import { D1Conflict } from "./d1-db";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { montraDeployment, montraLaunchAbi, MONTRA_POOL_MANAGER } from "./montra";

function indexedLaunch(log: { data: `0x${string}`; topics: any }, montra: boolean) {
  if (montra) {
    const { args } = decodeEventLog({ abi: montraLaunchAbi, data: log.data, topics: log.topics });
    return {
      token: args.token.toLowerCase(),
      curve: zeroAddress,
      native: args.quote === zeroAddress && args.quoteIsCurrency0,
      poolId: args.poolId,
    };
  }
  const event = decodeEventLog({ abi: factoryAbi, data: log.data, topics: log.topics });
  if (event.eventName !== "TokenLaunched") return;
  return {
    token: event.args.token.toLowerCase(),
    curve: event.args.curve.toLowerCase(),
    native: event.args.pairToken === zeroAddress,
    poolId: undefined,
  };
}
class IndexCheckpointChanged extends Error {}
// Keep each INSERT below D1's 100 binding limit, while preserving one atomic
// event/transfer/checkpoint commit. Per-row INSERTs made backfill too slow.
async function insertRows(
  tx: DB,
  table: string,
  columns: string[],
  rows: unknown[][],
  conflict = "ON CONFLICT DO NOTHING",
) {
  const size = Math.floor(100 / columns.length);
  for (let offset = 0; offset < rows.length; offset += size) {
    const chunk = rows.slice(offset, offset + size);
    const values = chunk
      .map(
        (row, i) =>
          `(${row.map((_, j) => `$${i * columns.length + j + 1}`).join(",")})`,
      )
      .join(",");
    await tx.query(
      `INSERT INTO ${table}(${columns.join(",")}) VALUES ${values} ${conflict}`,
      chunk.flat(),
    );
  }
}
export async function rollback(db: DB, from: bigint) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      "SELECT number,hash FROM chain_blocks WHERE number < $1 ORDER BY number DESC LIMIT 1",
      [from.toString()],
    );
    for (const table of ["chain_events", "transfers", "market_samples"])
      await tx.query(`DELETE FROM ${table} WHERE block_number >= $1`, [
        from.toString(),
      ]);
    await tx.query("DELETE FROM chain_blocks WHERE number >= $1", [
      from.toString(),
    ]);
    // Market provenance is rebuilt from retained factory logs after a reorg.
    await tx.query("DELETE FROM markets");
    await tx.query(
      "UPDATE agents SET status='error',error='Chain reorganization: reconcile holdings before resuming' WHERE status='active'",
    );
    await tx.query(
      "UPDATE transactions SET status='reorg_review' WHERE status='confirmed' AND (receipt->>'blockNumber')::numeric >= $1",
      [from.toString()],
    );
    if (rows[0])
      await tx.query(
        "UPDATE checkpoints SET block_number=$1,block_hash=$2 WHERE name='pons'",
        [rows[0].number, rows[0].hash],
      );
    else await tx.query("DELETE FROM checkpoints WHERE name='pons'");
  });
}
export async function rebuildMarkets(db: DB, from?: bigint, to?: bigint, montraFactory?: Address) {
  const factory = montraFactory ?? FACTORY;
  const { rows } = await db.query(
    "SELECT * FROM chain_events WHERE lower(address)=lower($1)" +
      (from !== undefined && to !== undefined
        ? " AND block_number >= $2 AND block_number <= $3"
        : "") +
      " ORDER BY block_number,log_index",
    from !== undefined && to !== undefined
      ? [factory, from.toString(), to.toString()]
      : [factory],
  );
  for (const r of rows) {
    try {
      const launch = indexedLaunch(r as { data: `0x${string}`; topics: any }, Boolean(montraFactory));
      if (launch) {
        const block = (
          await db.query("SELECT timestamp FROM chain_blocks WHERE number=$1", [
            r.block_number,
          ])
        ).rows[0];
        await db.query(
          "INSERT INTO markets(token,curve,launched_at,supported,reason,pool_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
          [
            launch.token,
            launch.curve,
            block.timestamp,
            launch.native,
            launch.native ? null : "Unsupported custom quote asset",
            launch.poolId ?? null,
          ],
        );
      }
    } catch {}
  }
}
export async function indexOnce(
  db: DB,
  client: PublicClient,
  start: bigint,
  confirmations = 12n,
  maxLogBlocks = 100n,
  batchBlocks = 100n,
  headerLimit?: number,
  filterLimit = 1000,
  headerBatchSize = 10,
) {
  if (
    maxLogBlocks < 1n ||
    maxLogBlocks > 10000n ||
    batchBlocks < 1n ||
    batchBlocks > 10000n
  )
    throw new Error("Invalid RPC log block limit");
  if (headerLimit !== undefined && (!Number.isInteger(headerLimit) || headerLimit < 2))
    throw new Error("Invalid block header limit");
  if (!Number.isInteger(filterLimit) || filterLimit < 3 || filterLimit > 1000)
    throw new Error("Invalid RPC log filter limit");
  if (!Number.isInteger(headerBatchSize) || headerBatchSize < 1 || headerBatchSize > 50)
    throw new Error("Invalid RPC header batch size");
  const chain = await client.getChainId();
  if (chain !== 4663 && chain !== ELYSIUM_CHAIN_ID)
    throw new Error("Indexer RPC is on the wrong chain");
  const tip = await client.getBlockNumber();
  if (tip < confirmations) return;
  const safe = tip - confirmations;
  const montra = chain === ELYSIUM_CHAIN_ID;
  const factory = montra ? (await montraDeployment(client, safe)).factory : FACTORY;
  const cp = (await db.query("SELECT * FROM checkpoints WHERE name='pons'"))
    .rows[0];
  if (cp) {
    const current = await client.getBlock({
      blockNumber: BigInt(cp.block_number),
    });
    if (current.hash !== cp.block_hash) {
      let ancestor = BigInt(cp.block_number);
      while (ancestor >= start) {
        const known = (
          await db.query("SELECT hash FROM chain_blocks WHERE number=$1", [
            ancestor.toString(),
          ])
        ).rows[0];
        const actual = await client.getBlock({ blockNumber: ancestor });
        if (known?.hash === actual.hash) break;
        const prior = (
          await db.query(
            "SELECT number FROM chain_blocks WHERE number < $1 ORDER BY number DESC LIMIT 1",
            [ancestor.toString()],
          )
        ).rows[0];
        ancestor = prior ? BigInt(prior.number) : start - 1n;
      }
      await rollback(db, ancestor + 1n);
      await rebuildMarkets(db, undefined, undefined, montra ? factory : undefined);
      return { caughtUp: false };
    }
  }
  const from = cp ? BigInt(cp.block_number) + 1n : start;
  if (from > safe) {
    await heartbeat(db, "indexer", true, "Confirmed logs up to date");
    return { caughtUp: true };
  }
  const window = batchBlocks - 1n;
  let to = from + window < safe ? from + window : safe;
  let factoryLogs = await logsInRanges(
    client,
    {
      address: factory,
      fromBlock: from,
      toBlock: to,
    },
    maxLogBlocks,
  );
  const known = (
    await db.query(
      "SELECT token,curve,pool_id FROM markets WHERE supported=true",
    )
  ).rows;
  for (const log of factoryLogs) {
    try {
      const launch = indexedLaunch(log, montra);
      if (launch?.native)
        known.push({ token: launch.token, curve: launch.curve, pool_id: launch.poolId });
    } catch {}
  }
  const addresses = [
    ...new Set(
      known.flatMap((x) => montra ? [x.token] : [x.token, x.curve]).map((x) => x.toLowerCase()),
    ),
  ] as Address[];
  // PoolManager is shared with unrelated protocols. Reading all its events
  // exceeds provider limits and records irrelevant activity. Only verified
  // native-ETH PONS pool IDs and their Swap events belong in this index.
  const cache = new Map<string, `0x${string}`>();
  const poolIds: `0x${string}`[] = [];
  for (const market of known) {
    const token = market.token.toLowerCase();
    let id = market.pool_id;
    if (id && !/^0x[0-9a-f]{64}$/i.test(id))
      throw new Error("Invalid persisted pool identity");
    if (!id) {
      if (montra) throw new Error("Indexed Montra launch is missing its pool identity");
      const launch = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "getLaunchedToken",
        args: [market.token],
        blockNumber: to,
      });
      if (
        !launch.exists ||
        launch.token.toLowerCase() !== token ||
        launch.curve.toLowerCase() !== market.curve.toLowerCase() ||
        launch.pairToken !== zeroAddress
      )
        throw new Error("Indexed launch provenance changed");
      id = keccak256(
        encodeAbiParameters(
          [
            { type: "address" },
            { type: "address" },
            { type: "uint24" },
            { type: "int24" },
            { type: "address" },
          ],
          [zeroAddress, market.token, launch.poolFee, launch.tickSpacing, HOOK],
        ),
      );
    }
    cache.set(token, id);
    poolIds.push(id);
  }
  let logs = [...factoryLogs];
  const swapEvent = swapAbi.find((event) => event.type === "event")!;
  const groups: (() => Promise<any[]>)[] = [];
  // Group filters, not block coverage: fewer round trips publish the same
  // confirmed events sooner. Result-size limits still split block ranges.
  // Public RPC counts the PoolManager address and Swap topic together with
  // pool selectors. Leave two slots within its 1000-selector request cap.
  const poolFilterLimit = filterLimit - 2;
  for (let i = 0; i < poolIds.length; i += poolFilterLimit)
    groups.push(() =>
      logsInRanges(
        client,
        {
          address: montra ? MONTRA_POOL_MANAGER : POOL_MANAGER,
          event: swapEvent,
          args: { id: poolIds.slice(i, i + poolFilterLimit) },
          fromBlock: from,
          toBlock: to,
        },
        maxLogBlocks,
      ),
    );
  for (let i = 0; i < addresses.length; i += filterLimit)
    groups.push(() =>
      logsInRanges(
        client,
        {
          address: addresses.slice(i, i + filterLimit),
          fromBlock: from,
          toBlock: to,
        },
        maxLogBlocks,
      ),
    );
  // Bound concurrent ranges; the transport enforces the shared request budget.
  // Every group must complete before canonical validation and atomic commit.
  const grouped: any[][] = new Array(groups.length);
  let group = 0;
  const lanes = await Promise.allSettled(
    Array.from({ length: Math.min(2, groups.length) }, async () => {
      try {
        while (group < groups.length) {
          const index = group++;
          grouped[index] = await groups[index]();
        }
      } catch (error) {
        group = groups.length;
        throw error;
      }
    }),
  );
  const failed = lanes.find((lane) => lane.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
  logs.push(...grouped.flat());
  const blocks = new Map<bigint, any>();
  // Preserve confirmed range anchors and every event-bearing block. Empty
  // historical blocks do not each require a separate RPC request and D1 row.
  let required = [
    ...new Set([
      from,
      to,
      ...logs.map((l) => l.blockNumber).filter((n): n is bigint => n !== null),
    ]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (required.some((n) => n < from || n > to))
    throw new Error("RPC returned logs outside requested range");
  // Workers have a per-invocation subrequest budget. Commit a canonical
  // prefix of the fetched range and resume at the next block on the next tick.
  if (headerLimit !== undefined && required.length > headerLimit) {
    required = required.slice(0, headerLimit);
    to = required.at(-1)!;
    logs = logs.filter((log) => log.blockNumber === null || log.blockNumber <= to);
    factoryLogs = factoryLogs.filter((log) => log.blockNumber === null || log.blockNumber <= to);
  }
  // Shrink a dense range before fetching hundreds of block headers that cannot
  // fit in one atomic D1 commit. Empty ranges retain the large catch-up window.
  if (
    db.kind === "d1" &&
    batchBlocks > 1n &&
    Math.ceil(required.length / 33) +
      Math.ceil(logs.length / 14) +
      Math.ceil(logs.length / 12) +
      Math.ceil(factoryLogs.length / 20) +
      1 >
      400
  )
    return indexOnce(
      db,
      client,
      start,
      confirmations,
      maxLogBlocks,
      batchBlocks / 2n,
      headerLimit,
      filterLimit,
      headerBatchSize,
    );
  for (let n = 0; n < required.length; n += headerBatchSize) {
    const numbers = required.slice(n, n + headerBatchSize);
    const batch = await Promise.all(
      numbers.map((blockNumber) => client.getBlock({ blockNumber })),
    );
    for (const b of batch) blocks.set(b.number!, b);
  }
  // Check adjacent anchors and the old checkpoint. Re-read the range end after
  // fetching logs to reject a branch change before committing this range.
  let previous = cp?.block_hash;
  let previousNumber = from - 1n;
  for (const b of blocks.values()) {
    if (
      previous &&
      b.number === previousNumber + 1n &&
      b.parentHash !== previous
    )
      throw new Error("Reorg during index batch");
    previous = b.hash;
    previousNumber = b.number;
  }
  if (
    (await client.getBlock({ blockNumber: to })).hash !== blocks.get(to).hash ||
    (cp &&
      (await client.getBlock({ blockNumber: BigInt(cp.block_number) })).hash !==
        cp.block_hash)
  )
    throw new Error("Reorg during index batch");
  try {
    await db.transaction(
      async (tx) => {
        const current = (
          await tx.query("SELECT * FROM checkpoints WHERE name='pons'")
        ).rows[0];
        if (
          current?.block_hash !== cp?.block_hash ||
          String(current?.block_number) !== String(cp?.block_number)
        )
        throw new IndexCheckpointChanged("Another indexer advanced the checkpoint");
        await insertRows(
          tx,
          "chain_blocks",
          ["number", "hash", "timestamp"],
          [...blocks.values()].map((b) => [
            b.number.toString(),
            b.hash,
            b.timestamp.toString(),
          ]),
          "ON CONFLICT(number) DO UPDATE SET hash=excluded.hash,timestamp=excluded.timestamp",
        );
        const events: unknown[][] = [],
          transfers: unknown[][] = [],
          markets: unknown[][] = [];
        for (const log of logs) {
          if (
            log.blockNumber === null ||
            !log.transactionHash ||
            log.logIndex === null ||
            log.blockHash !== blocks.get(log.blockNumber)?.hash
          )
            throw new Error("Unconfirmed or changed log");
          events.push([
            log.blockNumber.toString(),
            log.blockHash,
            log.transactionHash,
            log.logIndex,
            log.address,
            json(log.topics),
            log.data,
          ]);
          if (
            known.some(
              (x) => x.token.toLowerCase() === log.address.toLowerCase(),
            )
          )
            try {
              const e = decodeEventLog({
                abi: tokenAbi,
                data: log.data,
                topics: log.topics,
              });
              if (e.eventName === "Transfer")
                transfers.push([
                  log.address.toLowerCase(),
                  log.blockNumber.toString(),
                  blocks.get(log.blockNumber).timestamp.toString(),
                  log.transactionHash,
                  log.logIndex,
                  e.args.from.toLowerCase(),
                  e.args.to.toLowerCase(),
                  e.args.value.toString(),
                ]);
            } catch {}
        }
        await insertRows(
          tx,
          "chain_events",
          [
            "block_number",
            "block_hash",
            "tx_hash",
            "log_index",
            "address",
            "topics",
            "data",
          ],
          events,
        );
        await insertRows(
          tx,
          "transfers",
          [
            "token",
            "block_number",
            "at",
            "tx_hash",
            "log_index",
            "sender",
            "recipient",
            "amount",
          ],
          transfers,
        );
        await tx.query(
          "INSERT INTO checkpoints(name,block_number,block_hash) VALUES('pons',$1,$2) ON CONFLICT(name) DO UPDATE SET block_number=$1,block_hash=$2",
          [to.toString(), blocks.get(to).hash],
        );
        // Discovery and checkpoint must become visible together, including restart.
        for (const log of factoryLogs) {
          let event;
          try {
            event = indexedLaunch(log, montra);
          } catch {
            continue;
          }
          if (event)
            markets.push([
              event.token,
              event.curve,
              blocks.get(log.blockNumber!).timestamp.toString(),
              event.native,
              event.native ? null : "Unsupported custom quote asset",
              event.poolId ?? cache.get(event.token) ?? null,
            ]);
        }
        await insertRows(
          tx,
          "markets",
          ["token", "curve", "launched_at", "supported", "reason", "pool_id"],
          markets,
        );
        // Persist verified immutable pool identities in the same canonical batch
        // as events and checkpoint. A rollback deletes/rebuilds markets, clearing
        // these identities as well. Keep updates below D1's binding limit.
        const missing = known.filter((m) => !m.pool_id);
        for (let i = 0; i < missing.length; i += 30) {
          const chunk = missing.slice(i, i + 30);
          const params = chunk.flatMap((m) => [
            m.token.toLowerCase(),
            cache!.get(m.token.toLowerCase()),
          ]);
          const cases = chunk
            .map((_, j) => `WHEN $${j * 2 + 1} THEN $${j * 2 + 2}`)
            .join(" ");
          const tokens = chunk.map((_, j) => `$${j * 2 + 1}`).join(",");
          await tx.query(
            `UPDATE markets SET pool_id=CASE token ${cases} ELSE pool_id END WHERE token IN (${tokens})`,
            params,
          );
        }
      },
      {
        checkpoint: {
          table: "checkpoints",
          number: cp ? String(cp.block_number) : null,
          hash: cp?.block_hash ?? null,
        },
      },
    );
  } catch (error) {
    // A second runtime may finish the same range during a rolling restart.
    // Reload its checkpoint next cycle instead of stopping all agents.
    if (error instanceof IndexCheckpointChanged || error instanceof D1Conflict)
      return { caughtUp: false };
    // This specific error occurs before any batch is submitted. Never retry an
    // ambiguous network failure or a financially consequential operation.
    if (
      db.kind === "d1" &&
      error instanceof Error &&
      error.message.includes("batch limit exceeded") &&
      batchBlocks > 1n
    )
      return indexOnce(
        db,
        client,
        start,
        confirmations,
        maxLogBlocks,
        batchBlocks / 2n,
        headerLimit,
      );
    throw error;
  }
  const caughtUp = to === safe;
  // Catch-up scheduling and live-data health are different: on this fast chain
  // a bounded batch can trail the head by a few blocks while remaining fresh.
  // Use the same 60-second coverage boundary as readiness; per-market strategy
  // freshness checks remain stricter and still run before trading.
  const age = Date.now() / 1000 - Number(blocks.get(to).timestamp);
  const healthy =
    ["live-window", "recording-window"].includes(process.env.MARKET_DATA_MODE || "")
      ? age >= -10 && age <= 60
      : caughtUp;
  await heartbeat(
    db,
    "indexer",
    healthy,
    `Indexed confirmed block ${to}; target ${safe}; remaining ${safe - to}`,
  );
  return { caughtUp };
}
// Cohort = addresses with positive balances at the beginning of the lookback.
// Retention = cohort addresses still positive / cohort size. Transfer logs, never volume.
export async function holderRetention(
  db: DB,
  token: string,
  startTime: number,
  endTime: number,
  excluded: string[],
) {
  const { rows } = await db.query(
    "SELECT sender,recipient,amount,at FROM transfers WHERE token=$1 AND at <= $2 ORDER BY block_number,log_index",
    [token.toLowerCase(), endTime],
  );
  const balances = new Map<string, bigint>(),
    baseline = new Set<string>();
  const exclude = new Set([
    zeroAddress,
    "0x000000000000000000000000000000000000dead",
    ...excluded.map((x) => x.toLowerCase()),
  ]);
  let captured = false;
  for (const r of rows) {
    if (Number(r.at) > startTime && !captured) {
      for (const [a, b] of balances)
        if (b > 0n && !exclude.has(a)) baseline.add(a);
      captured = true;
    }
    const amount = BigInt(r.amount);
    balances.set(r.sender, (balances.get(r.sender) ?? 0n) - amount);
    balances.set(r.recipient, (balances.get(r.recipient) ?? 0n) + amount);
  }
  if (!captured)
    for (const [a, b] of balances)
      if (b > 0n && !exclude.has(a)) baseline.add(a);
  if (!baseline.size) return undefined;
  const retained = [...baseline].filter(
    (a) => (balances.get(a) ?? 0n) > 0n,
  ).length;
  return {
    bps: Math.floor((retained * 10000) / baseline.size),
    at: endTime,
    source: "transfer-cohort" as const,
  };
}
