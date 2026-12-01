// Only these exact errors have an automatic recovery path in the worker.
export const RECOVERABLE_ERRORS = [
  "Temporary service outage; waiting for verified recovery",
  "indexer unavailable. Reconcile before resuming.",
  "Execution prerequisites unavailable. Review readiness before resuming.",
  "Indexer is unavailable or stale",
];
export const isRecovering = (status: string, error?: string | null) =>
  status === "error" && RECOVERABLE_ERRORS.includes(error || "");
