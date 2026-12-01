import { DurableObject } from "cloudflare:workers";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { liveRelease } from "../shared/live-release";
import { heartbeat, type DB } from "../server/db";
import { indexLiveOnce, liveMarketStore } from "../server/live-markets";
import {
  collectMarketsOnce,
  collectorAdapter,
} from "../server/market-collector";
import { rpcClient } from "../server/pons";
import { montraIndexRpc, rateLimited, withVerifiedElysiumLogs } from "../server/history-rpc";
import { createLogPacedReadBudget, withRpcReadBudget } from "../server/rpc-budget";
import { logRangeLimit } from "../server/rpc-logs";
import { serviceFailure } from "../server/service-diagnostics";
import {
  suspendForRecovery,
  transientServiceError,
} from "../server/service-recovery";
import { observeSigner } from "../server/signer-health";
import { signerPreflight } from "../server/signer-preflight";
import { workerOnce } from "../server/worker";
import { executionDatabase, serviceFetch } from "./native-services";

const intervals = {
  indexer: 5000,
  worker: 5000,
  "market-watch": 3000,
  "market-discovery": 5000,
};
type Lane = keyof typeof intervals;

interface Env {
  LOOPS: DurableObjectNamespace<ExecutionLoop>;
  DATABASE_SERVICE: Fetcher;
  SIGNER_SERVICE: Fetcher;
  D1_AUTH_TOKEN?: string;
  PONS_RPC_URL?: string;
  PONS_INDEX_RPC_URL?: string;
  PONS_LOG_BLOCK_RANGE?: string;
  EXECUTION_MODE?: string;
  LIVE_TRADING_ENABLED?: string;
  VERIFIED_MANIFEST_JSON?: string;
}

export class ExecutionLoop extends DurableObject<Env> {
  private db?: DB;

  async start(lane: Lane) {
    await this.ctx.storage.put("lane", lane);
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 1);
  }

  async alarm() {
    const lane = await this.ctx.storage.get<Lane>("lane");
    if (!lane) return;
    const db = (this.db ??= executionDatabase(
      this.env.DATABASE_SERVICE,
      this.env.D1_AUTH_TOKEN,
    ));
    let delay = intervals[lane];
    try {
      delay = (await withRpcReadBudget(() => this.run(db, lane))) ?? delay;
    } catch (error) {
      delay = 30000;
      await heartbeat(
        db,
        lane,
        false,
        `Execution service unavailable [${serviceFailure(error)}]`,
      );
      if (lane === "worker" || lane === "indexer") {
        if (transientServiceError(error)) await suspendForRecovery(db);
        else
          await db.query(
            "UPDATE agents SET status='error',error=$1 WHERE status='active'",
            [`${lane} failed; manual review required.`],
          );
      }
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + delay);
    }
  }

  private async run(db: DB, lane: Lane) {
    const {
      EXECUTION_MODE,
      VERIFIED_MANIFEST_JSON,
      LIVE_TRADING_ENABLED,
      PONS_RPC_URL,
    } = this.env;
    const release = liveRelease({ EXECUTION_MODE, VERIFIED_MANIFEST_JSON });
    const live =
      release?.chainId === ELYSIUM_CHAIN_ID && LIVE_TRADING_ENABLED === "true";
    if (LIVE_TRADING_ENABLED === "true" && !live)
      throw new Error("Verified Elysium live configuration is required");
    if (lane === "indexer") {
      const indexUrl = this.env.PONS_INDEX_RPC_URL || PONS_RPC_URL;
      if (!indexUrl) throw new Error("Elysium RPC is unavailable");
      const host = new URL(indexUrl).hostname;
      const montraRpc = host === "rpc.montramarkets.xyz";
      // Triport admits a single log read per second on its trial plan.
      const logSpacing = host === "triport.io" ? 1100 : montraRpc ? 650 : 0;
      const budget = logSpacing ? createLogPacedReadBudget(logSpacing) : undefined;
      const indexRpc = montraRpc && budget
        ? montraIndexRpc(indexUrl, budget)
        : rpcClient(indexUrl, budget);
      if ((await indexRpc.getChainId()) !== ELYSIUM_CHAIN_ID)
        throw new Error("Elysium RPC is on the wrong chain");
      const logBlocks = logRangeLimit(this.env.PONS_LOG_BLOCK_RANGE || (montraRpc ? "1600" : "1000"));
      const logUrl = montraRpc && PONS_RPC_URL && new URL(PONS_RPC_URL).hostname === "triport.io"
        ? PONS_RPC_URL : undefined;
      const fallback = logUrl && await this.ctx.storage.get<boolean>("montra-logs-next");
      if (fallback) await this.ctx.storage.delete("montra-logs-next");
      const wideLogs = logUrl && !fallback ? logUrl : undefined;
      try {
        const progress = await indexLiveOnce(
          db,
          wideLogs ? withVerifiedElysiumLogs(indexRpc, rpcClient(wideLogs, createLogPacedReadBudget(2500))) : indexRpc,
          12n,
          logBlocks,
          montraRpc ? (logBlocks < 1600n ? logBlocks : 1600n) : 120n,
          liveMarketStore(db),
          montraRpc ? 240 : 8,
          wideLogs ? 400 : montraRpc ? 90 : undefined,
          montraRpc ? 40 : undefined,
        );
        if (progress && !progress.caughtUp) return Math.max(250, logSpacing);
      } catch (error) {
        if (wideLogs && rateLimited(error)) await this.ctx.storage.put("montra-logs-next", true);
        throw error;
      }
    } else if (lane === "worker") {
      const signer = serviceFetch(this.env.SIGNER_SERVICE);
      if (live) {
        await observeSigner(db, signer);
        await workerOnce(db, signer);
      } else {
        await signerPreflight(db, process.env, signer, ELYSIUM_CHAIN_ID);
        await heartbeat(db, "worker", false, "Trading is in standby");
      }
    } else if (live) {
      await collectMarketsOnce(
        db,
        collectorAdapter(),
        lane === "market-watch" ? "watch" : "discovery",
      );
    }
  }
}

export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
  async scheduled(_event: ScheduledController, env: Env) {
    const live = env.LIVE_TRADING_ENABLED === "true";
    const lanes: Lane[] = live
      ? ["indexer", "worker", "market-watch", "market-discovery"]
      : ["indexer", "worker"];
    await Promise.all(
      lanes.map((lane) => env.LOOPS.getByName(lane).start(lane)),
    );
  },
} satisfies ExportedHandler<Env>;
