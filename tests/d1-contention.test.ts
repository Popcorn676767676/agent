import { expect, it, vi } from "vitest";
import { D1Conflict, openD1 } from "../server/d1-db";
import { isRecovering } from "../shared/recovery-state";
import { setupStep } from "../src/setup-flow";
it("backs off only definite conflicts and keeps the five-attempt cap", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0,
      commits = 0;
    const db = openD1(async (request) => {
      if (request.op === "read") {
        reads++;
        return { revision: reads, results: [[]] };
      }
      commits++;
      throw new D1Conflict();
    });
    const operation = db.transaction((tx) => tx.query("DELETE FROM jobs"));
    const assertion = expect(operation).rejects.toBeInstanceOf(D1Conflict);
    await vi.advanceTimersByTimeAsync(0);
    expect(commits).toBe(1);
    await vi.runAllTimersAsync();
    await assertion;
    expect(commits).toBe(5);
  } finally {
    vi.useRealTimers();
  }
});
it("does not retry ambiguous writes or explicitly non-retryable transactions", async () => {
  for (const [error, options] of [
    [new Error("Response lost"), undefined],
    [new D1Conflict(), { retry: false }],
  ] as const) {
    let commits = 0;
    const db = openD1(async (request) => {
      if (request.op === "read") return { revision: 1, results: [[]] };
      commits++;
      throw error;
    });
    await expect(
      db.transaction((tx) => tx.query("DELETE FROM jobs"), options),
    ).rejects.toBe(error);
    expect(commits).toBe(1);
  }
});
it("distinguishes automatic recovery from manual safety errors and prevents relaunch during recovery", () => {
  const error = "Temporary service outage; waiting for verified recovery";
  expect(isRecovering("error", error)).toBe(true);
  expect(isRecovering("paused", error)).toBe(false);
  expect(
    isRecovering(
      "error",
      "Signer unavailable; request retained for reconciliation, not retried",
    ),
  ).toBe(false);
  expect(isRecovering("error", "Transaction reverted")).toBe(false);
  expect(
    setupStep({
      status: "error",
      error,
      hasWallet: true,
      wallet: {},
      pending: false,
      health: { status: "ready" },
    }).action,
  ).toBe("check");
});
