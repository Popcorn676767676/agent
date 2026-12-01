import type { DB } from "./db";
import { rateLimited } from "./history-rpc";
import { D1Conflict } from "./d1-db";
import { RECOVERABLE_ERRORS } from "../shared/recovery-state";

export const TEMPORARY_OUTAGE =
  "Temporary service outage; waiting for verified recovery";
export function transientServiceError(error: unknown): boolean {
  if (error instanceof D1Conflict || rateLimited(error)) return true;
  let e = error as any;
  for (let i = 0; e && i < 8; i++, e = e.cause) {
    if (
      ["TimeoutError", "AbortError"].includes(e.name) ||
      [
        "ECONNRESET",
        "ETIMEDOUT",
        "ECONNREFUSED",
        "EAI_AGAIN",
        "ENOTFOUND",
      ].includes(e.code) ||
      [502, 503, 504].includes(e.status) ||
      e.message === "fetch failed" ||
      e.message === "Indexer is unavailable or stale"
    )
      return true;
  }
  return false;
}
export async function suspendForRecovery(db: DB) {
  await db.query(
    "UPDATE agents SET status='error',error=$1 WHERE status='active'",
    [TEMPORARY_OUTAGE],
  );
}
// A scan finishing after an indexer outage must not erase the recovery marker.
// Also preserve a pause, configuration edit or manual-review error received
// while the scan was in flight.
export async function finishAgentScan(db: DB, id: string, version: number) {
  await db.query(
    "UPDATE agents SET last_data_at=now(),error=NULL WHERE id=$1 AND version=$2 AND status='active'",
    [id, version],
  );
}
// Called only after receipt reconciliation and full readiness checks. This never
// resumes owner-paused agents or errors from reverts, nonce changes or reorgs.
export async function resumeServiceOutages(db: DB) {
  await db.transaction(async (tx) => {
    for (const reason of RECOVERABLE_ERRORS) {
      await tx.query(
        "UPDATE agents SET status='active',error=NULL,updated_at=now() WHERE status='error' AND error=$1 AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.agent_id=agents.id AND t.status IN ('signing','signed','submitted','reorg_review','replaced_review'))",
        [reason],
      );
    }
  });
}
