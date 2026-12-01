import { type DB, heartbeat } from "./db";
import { workerOnce } from "./worker";
import { indexOnce } from "./indexer";
import { rpcClient } from "./pons";
import { logRangeLimit } from "./rpc-logs";
import { deliverTelegramAlert } from "./telegram-alerts";
import { observeSigner } from "./signer-health";
import { historyRpcClient, rateLimited } from "./history-rpc";
import { indexLiveOnce, currentWindowMode, recordingMarketStore } from "./live-markets";
import { prepareRecordingWindow } from "./recording-markets";
import { collectMarketsOnce, collectorAdapter } from "./market-collector";
import { transientServiceError, suspendForRecovery } from "./service-recovery";
import { serviceFailure } from "./service-diagnostics";
export function runLoops(db: DB, services = ["indexer", "worker"]) {
  let stopping = false;
  const indexUrl = process.env.PONS_INDEX_RPC_URL || process.env.PONS_RPC_URL;
  const indexClient = indexUrl
    ? historyRpcClient(
        indexUrl,
        currentWindowMode(),
        process.env.PONS_RPC_URL || indexUrl,
        process.env.PONS_ARCHIVE_RPC_URL || process.env.PONS_RPC_URL || indexUrl,
      )
    : rpcClient();
  const loops = services.map(async (service) => {
    let failures = 0;
    while (!stopping) {
      let delay = 5000;
      try {
        if (service === "worker") {
          await observeSigner(db);
          await workerOnce(db);
        } else if (!process.env.PONS_RPC_URL || !process.env.PONS_START_BLOCK)
          await heartbeat(
            db,
            "indexer",
            false,
            "RPC and verified deployment start block are required",
          );
        else {
          if (process.env.MARKET_DATA_MODE === "recording-window")
            await prepareRecordingWindow(db, indexClient, BigInt(process.env.PONS_CONFIRMATIONS || 12));
          const progress =
            currentWindowMode()
              ? await indexLiveOnce(
                  db,
                  indexClient,
                  BigInt(process.env.PONS_CONFIRMATIONS || 12),
                  logRangeLimit(process.env.PONS_LOG_BLOCK_RANGE),
                  200n,
                  process.env.MARKET_DATA_MODE === "recording-window" ? recordingMarketStore(db) : undefined,
                )
              : await indexOnce(
                  db,
                  indexClient,
                  BigInt(process.env.PONS_START_BLOCK),
                  BigInt(process.env.PONS_CONFIRMATIONS || 12),
                  logRangeLimit(process.env.PONS_LOG_BLOCK_RANGE),
                  logRangeLimit(process.env.PONS_INDEX_BATCH_BLOCKS || "100"),
                );
          // caughtUp refers to the head at the START of the batch. On the live
          // chain new blocks arrive during reads/commit; do not add five more
          // seconds to checkpoint age. The RPC transport still paces requests.
          if (
            progress &&
            (!progress.caughtUp ||
              currentWindowMode())
          )
            delay = 100;
        }
        failures = 0;
      } catch (error) {
        failures++;
        delay = Math.min(60000, 5000 * 2 ** Math.min(failures - 1, 4));
        await heartbeat(
          db,
          service,
          false,
          service === "indexer" && rateLimited(error)
            ? `History RPC rate limited; backing off before retrying reads [${serviceFailure(error)}]`
            : `${service} failed [${serviceFailure(error)}]; inspect RPC and persisted transaction state`,
        );
        if (transientServiceError(error)) await suspendForRecovery(db);
        else
          await db.query(
            "UPDATE agents SET status='error',error=$1 WHERE status='active'",
            [`${service} failed; manual review required.`],
          );
      }
      if (service === "worker") {
        try {
          await deliverTelegramAlert(db);
        } catch {
          console.error(
            "Alert delivery unavailable; inspect persisted service health",
          );
        }
      }
      await new Promise((r) => setTimeout(r, delay));
    }
  });
  if (services.includes("worker") && process.env.PONS_RPC_URL) {
    const observationAdapter = collectorAdapter();
    for (const lane of ["watch", "discovery"] as const)
      loops.push(
        (async () => {
          while (!stopping) {
            try {
              await collectMarketsOnce(db, observationAdapter, lane);
            } catch (error) {
              await heartbeat(
                db,
                `market-${lane}`,
                false,
                `Collector could not verify fresh canonical market data [${serviceFailure(error)}]`,
              ).catch(() => {});
            }
            await new Promise((r) =>
              setTimeout(r, lane === "watch" ? 1000 : 5000),
            );
          }
        })(),
      );
  }
  return async () => {
    stopping = true;
    await Promise.all(loops);
  };
}
