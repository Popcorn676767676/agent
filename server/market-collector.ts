import { sharedReadBudget } from "./rpc-budget";
import { createPublicClient, http, type Address } from "viem";
import { heartbeat, type DB } from "./db";
import { marketStore } from "./live-markets";
import { readMarket } from "./market-reader";
import { loadManifest, PonsAdapter } from "./pons";
import type { Agent } from "../shared/config";
import { serviceFailure } from "./service-diagnostics";
import { StaleMarketCheckpoint } from "./market-failure";
const attempts = new WeakMap<DB, Map<string, number>>();

// A separate read-only lane maintains history even when execution skips or is
// reconciling a trade. Slow discovery cannot displace established watch targets.
export function collectionTargets(
  markets: any[],
  agents: Agent[],
  positions: any[],
  lane: "watch" | "discovery",
  attempted: Map<string, number> = new Map(),
) {
  const held = new Set(positions.map((p) => String(p.token).toLowerCase()));
  const watch = (m: any) =>
    held.has(m.token.toLowerCase()) ||
    agents.some((a) => {
      const s = m.snapshot;
      return (
        // Early Bird reads entry quotes directly and needs no price history.
        // Only its holdings join the fast watch lane, avoiding an unbounded
        // watchlist when every indexed token is eligible for entry.
        a.config.plan !== "Early Bird" &&
        s &&
        BigInt(s.liquidity || 0) >= BigInt(a.config.minLiquidityWei)
      );
    });
  return markets
    .filter((m) => (lane === "watch" ? watch(m) : !watch(m)))
    .sort(
      (a, b) =>
        Number(held.has(b.token.toLowerCase())) -
          Number(held.has(a.token.toLowerCase())) ||
        Math.max(
          Number(a.snapshot?.updatedAt || 0),
          attempted.get(a.token) || 0,
        ) -
          Math.max(
            Number(b.snapshot?.updatedAt || 0),
            attempted.get(b.token) || 0,
          ),
    )
    .slice(0, lane === "discovery" ? 4 : markets.length);
}

export async function collectMarketsOnce(
  db: DB,
  adapter: PonsAdapter,
  lane: "watch" | "discovery",
) {
  const agents = (
    await db.query<Agent>(
      "SELECT * FROM agents WHERE status <> 'archived' AND wallet IS NOT NULL",
    )
  ).rows;
  if (!agents.length) return { sampled: 0, failed: 0 };
  const store = marketStore(db);
  const checkpoint = (
    await store.query(
      "SELECT b.timestamp FROM checkpoints c JOIN chain_blocks b ON b.number=c.block_number WHERE c.name='pons'",
    )
  ).rows[0];
  const freshness = Math.min(...agents.map((a) => a.config.staleAfterSec));
  if (
    !checkpoint ||
    Date.now() / 1000 - Number(checkpoint.timestamp) > freshness ||
    Number(checkpoint.timestamp) > Date.now() / 1000
  ) {
    await heartbeat(
      db,
      `market-${lane}`,
      false,
      "Waiting for a fresh confirmed index checkpoint; no stale observations recorded",
    );
    return { sampled: 0, failed: 0 };
  }
  const [markets, positions] = await Promise.all([
    store.query("SELECT * FROM markets WHERE supported=true"),
    db.query("SELECT token FROM positions"),
  ]);
  const manifest = await loadManifest();
  if (!manifest) throw new Error("Verified manifest unavailable");
  await adapter.verify(manifest);
  const config = {
    ...agents[0].config,
    plan: agents.some((a) => a.status === "active" && a.config.plan === "Dip Hunter")
      ? ("Dip Hunter" as const)
      : ("Trend Rider" as const),
    lookbackSec: Math.max(...agents.map((a) => a.config.lookbackSec)),
    staleAfterSec: Math.min(...agents.map((a) => a.config.staleAfterSec)),
  };
  let attempted = attempts.get(db);
  if (!attempted) {
    attempted = new Map();
    attempts.set(db, attempted);
  }
  const targets = collectionTargets(
    markets.rows,
    agents,
    positions.rows,
    lane,
    attempted,
  );
  let cursor = 0,
    sampled = 0,
    failed = 0;
  const failures = new Map<string, number>();
  await Promise.all(
    // Overlap state reads and database round trips so an established watchlist
    // is refreshed within its freshness window. RPC admission and multicall
    // batching still apply across all lanes; concurrency is not a rate limit.
    Array.from({ length: lane === "watch" ? 64 : 1 }, async () => {
      while (cursor < targets.length) {
        const row = targets[cursor++];
        attempted!.set(row.token, Date.now() / 1000);
        try {
          await readMarket(
            store,
            adapter,
            row,
            agents[0].wallet as Address,
            config,
            { verifiedManifest: manifest },
          );
          sampled++;
        } catch (error) {
          failed++;
          const reason =
            error instanceof StaleMarketCheckpoint
              ? "stale checkpoint"
              : serviceFailure(error);
          failures.set(reason, (failures.get(reason) || 0) + 1);
        }
      }
    }),
  );
  await heartbeat(
    db,
    `market-${lane}`,
    failed === 0,
    `${sampled}/${targets.length} canonical observations collected; ${failed} reads rejected` +
      (failed
        ? ` (${[...failures].map(([reason, count]) => `${reason}: ${count}`).join(", ")})`
        : ""),
  );
  return { sampled, failed };
}

export function collectorAdapter() {
  if (!process.env.PONS_RPC_URL) throw new Error("Market RPC is missing");
  return new PonsAdapter(
    createPublicClient({
      batch: { multicall: { deployless: true, batchSize: 4096, wait: 10 } },
      transport: (options) => {
        const base = http(process.env.PONS_RPC_URL, {
          timeout: 15000,
          retryCount: 0,
        })(options);
        return {
          ...base,
          request: sharedReadBudget(
            process.env.PONS_RPC_URL!,
            base.request,
          ) as typeof base.request,
        };
      },
    }),
  );
}
