import { expect, it } from "vitest";
import { serviceFailure } from "../server/service-diagnostics";
import { D1Conflict } from "../server/d1-db";
import { heartbeat } from "../server/db";
import { d1Fixture } from "./d1-fixture";

it("records bounded cause categories without leaking error payloads", () => {
  const error = Object.assign(
    new Error("https://rpc.example/SECRET raw tx 0xsecret"),
    {
      cause: {
        status: 503,
        code: "ECONNRESET",
        details: "SECRET",
        cause: { code: -32005 },
      },
    },
  );
  expect(serviceFailure(error)).toBe("ECONNRESET, http-503, rpc--32005");
  expect(serviceFailure(new D1Conflict())).toBe("database-conflict");
  expect(serviceFailure({ cause: { status: 429 } })).toContain("rate-limit");
  expect(
    serviceFailure({ name: "SECRET", code: "SECRET", message: "SECRET" }),
  ).toBe("unclassified-error");
  const cyclic: any = { code: "ETIMEDOUT" };
  cyclic.cause = cyclic;
  expect(serviceFailure(cyclic)).toBe("ETIMEDOUT");
});

it("D1 preserves incident cause and first recovery time across healthy heartbeats and recurrence", async () => {
  const { db } = await d1Fixture();
  try {
    await heartbeat(db, "indexer", false, "indexer failed [ETIMEDOUT]");
    await heartbeat(db, "indexer", false, "indexer failed [ETIMEDOUT]");
    let alerts = (await db.query("SELECT * FROM service_alerts ORDER BY id"))
      .rows;
    expect(alerts).toHaveLength(1);
    expect(alerts[0].resolved_at).toBeNull();
    await heartbeat(db, "indexer", true, "Caught up");
    const recovered = (
      await db.query("SELECT * FROM service_alerts ORDER BY id")
    ).rows[0];
    expect(recovered.resolved).toBe(true);
    expect(recovered.resolved_at).toBeTruthy();
    await heartbeat(db, "indexer", true, "Next block");
    await heartbeat(db, "indexer", false, "indexer failed [ETIMEDOUT]");
    alerts = (await db.query("SELECT * FROM service_alerts ORDER BY id")).rows;
    expect(alerts).toHaveLength(2);
    expect(alerts[0].message).toBe("indexer failed [ETIMEDOUT]");
    expect(alerts[0].resolved_at).toBe(recovered.resolved_at);
    expect(alerts[1].resolved).toBe(false);
    expect(alerts[1].resolved_at).toBeNull();
  } finally {
    await db.close();
  }
});
