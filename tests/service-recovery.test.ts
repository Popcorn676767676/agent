import { it, expect } from "vitest";
import { d1Fixture } from "./d1-fixture";
import {
  TEMPORARY_OUTAGE,
  transientServiceError,
  suspendForRecovery,
  resumeServiceOutages,
  finishAgentScan,
} from "../server/service-recovery";
import { D1Conflict } from "../server/d1-db";
import { claimJob } from "../server/worker";
import { evaluate } from "../shared/strategy";
import { config, market, account, position, now } from "./fixtures";
import { discoveryCandidates } from "../server/discovery";
it("preserves an outage racing scan completion, then recovers; stale scans cannot overwrite pauses or edits", async () => {
  const { db } = await d1Fixture();
  try {
    await db.query(
      "INSERT INTO agents(id,owner,profile,config,status) VALUES('race','owner','{}','{}','active')",
    );
    await suspendForRecovery(db);
    await finishAgentScan(db, "race", 1);
    expect(
      (await db.query("SELECT status,error FROM agents WHERE id='race'"))
        .rows[0],
    ).toEqual({ status: "error", error: TEMPORARY_OUTAGE });
    await resumeServiceOutages(db);
    await finishAgentScan(db, "race", 1);
    expect(
      (await db.query("SELECT status,error FROM agents WHERE id='race'"))
        .rows[0],
    ).toEqual({ status: "active", error: null });
    await db.query(
      "UPDATE agents SET status='paused',error='owner paused' WHERE id='race'",
    );
    await finishAgentScan(db, "race", 1);
    expect(
      (await db.query("SELECT error FROM agents WHERE id='race'")).rows[0]
        .error,
    ).toBe("owner paused");
    await db.query(
      "UPDATE agents SET status='active',version=2,error='new configuration' WHERE id='race'",
    );
    await finishAgentScan(db, "race", 1);
    expect(
      (await db.query("SELECT error FROM agents WHERE id='race'")).rows[0]
        .error,
    ).toBe("new configuration");
  } finally {
    await db.close();
  }
});
it("checks held tokens first and evaluates the unchanged stop only after fresh data returns", () => {
  const c = config(),
    p = position(),
    m = market();
  const before = JSON.stringify(c);
  m.price = (p.entryPrice * BigInt(10000 - c.stopLossBps - 1)) / 10000n;
  m.updatedAt = now - c.staleAfterSec - 1;
  expect(evaluate(c, m, account(), now, p).action).toBe("skip");
  m.updatedAt = now;
  expect(evaluate(c, m, account(), now, p)).toMatchObject({
    action: "sell",
    reason: "Loss trigger reached",
    amount: p.quantity,
  });
  const candidates = discoveryCandidates(
    [{ token: "new" }, { token: p.token }],
    [p],
    [],
    c,
    now,
  );
  expect(candidates[0].token).toBe(p.token);
  expect(JSON.stringify(c)).toBe(before);
});
it("recovers temporary D1 outages across restarts without changing limits or overriding user pause and safety errors", async () => {
  const { db } = await d1Fixture();
  try {
    for (const [id, status, error] of [
      ["live", "active", null],
      ["paused", "paused", TEMPORARY_OUTAGE],
      ["revert", "error", "Transaction reverted"],
      ["hard", "error", "indexer failed; manual review required."],
      ["old", "error", "indexer unavailable. Reconcile before resuming."],
    ])
      await db.query(
        "INSERT INTO agents(id,owner,profile,config,status,error) VALUES($1,'owner','{}',$2,$3,$4)",
        [
          id,
          JSON.stringify({ stopLossBps: 700, maxSlippageBps: 100 }),
          status,
          error,
        ],
      );
    await db.query("INSERT INTO jobs(agent_id) VALUES('live')");
    await suspendForRecovery(db);
    expect(await claimJob(db, "offline")).toBeNull();
    await db.query(
      "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('pending','live',1,'key','token','buy','signing','{}')",
    );
    await resumeServiceOutages(db);
    expect(await claimJob(db, "uncertain")).toBeNull();
    // The unresolved operation belongs to live, not old. Recovery must be per agent.
    expect(
      (await db.query("SELECT status FROM agents WHERE id='old'")).rows[0]
        .status,
    ).toBe("active");
    expect(
      (await db.query("SELECT status FROM agents WHERE id='live'")).rows[0]
        .status,
    ).toBe("error");
    await db.query(
      "UPDATE transactions SET status='confirmed' WHERE id='pending'",
    );
    await resumeServiceOutages(db);
    expect(await claimJob(db, "recovered")).toBe("live");
    const rows = (
      await db.query("SELECT id,status,config FROM agents ORDER BY id")
    ).rows;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      live: "active",
      old: "active",
      paused: "paused",
      revert: "error",
      hard: "error",
    });
    for (const row of rows)
      expect(row.config).toEqual({ stopLossBps: 700, maxSlippageBps: 100 });
    await db.query("UPDATE agents SET status='paused' WHERE id='live'");
    await resumeServiceOutages(db);
    expect(
      (await db.query("SELECT status FROM agents WHERE id='live'")).rows[0]
        .status,
    ).toBe("paused");
  } finally {
    await db.close();
  }
});
it("recognizes temporary transport failures without treating reverts and integrity errors as transient", () => {
  for (const e of [
    new D1Conflict(),
    { status: 429 },
    { cause: { code: "ECONNRESET" } },
    { name: "TimeoutError" },
    { status: 503 },
  ])
    expect(transientServiceError(e)).toBe(true);
  for (const e of [
    new Error("Transaction reverted"),
    new Error("Contract identity changed"),
    new Error("Reorg requires review"),
    { status: 401 },
  ])
    expect(transientServiceError(e)).toBe(false);
});
