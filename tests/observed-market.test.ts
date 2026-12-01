import { it, expect, vi } from "vitest";
import { currentObservedMarket, observedMarket } from "../server/observed-market";
import { evaluate } from "../shared/strategy";
import { config, market, account, now } from "./fixtures";
it("decodes persisted observations without treating the gas cap as a cost estimate", () => {
  const c = {
    ...config(),
    plan: "Quick Flip" as const,
    orderWei: "100000000000000",
    maxGasWei: "100000000000000",
    expectedMoveBps: 500,
    minNetEdgeBps: 100,
  };
  const m = {
    ...market(),
    gasWei: BigInt(c.maxGasWei),
    impactBps: 0,
    feeBps: 0,
    exitCostBps: 0,
  };
  const observation = observedMarket(
    JSON.parse(
      JSON.stringify(m, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    ),
  )!;
  expect(evaluate(c, observation, account(), now).action).toBe("skip");
  expect(
    evaluate(c, { ...observation, gasWei: 1000000000n }, account(), now).action,
  ).toBe("buy");
  expect(
    evaluate(c, { ...observation, gasWei: 10000000000000n }, account(), now)
      .action,
  ).toBe("skip");
  expect(
    evaluate(c, { ...observation, gasWei: 1000000000n }, account(), now + 31)
      .action,
  ).toBe("skip");
  expect(observedMarket({ price: "invalid", samples: [] })).toBeNull();
});

it("uses an observation refreshed during a slow scan and still enforces fees", async () => {
  const old = { ...market(), updatedAt: now - 40 };
  const fresh = { ...market(), feeBps: config().maxFeeBps + 1 };
  const query = vi.fn(async () => ({ rows: [{ snapshot: fresh }] }));
  const result = await currentObservedMarket({ query } as any, { token: old.token, snapshot: old }, 30, now);
  expect(query.mock.calls[0]).toEqual([
    "SELECT snapshot FROM markets WHERE token=$1 AND supported=true",
    [old.token],
  ]);
  expect(evaluate({ ...config(), plan: "Trend Rider" }, result!, account(), now)).toEqual({
    action: "skip", reason: "Current fees and recipient opening tax exceed the limit",
  });
});

it("does not make expired data fresh when the collector has no newer observation", async () => {
  const old = { ...market(), updatedAt: now - 40 };
  for (const rows of [[], [{ snapshot: old }], [{ snapshot: { price: "invalid" } }]]) {
    const result = await currentObservedMarket({ query: async () => ({ rows }) } as any, { token: old.token, snapshot: old }, 30, now);
    expect(evaluate(config(), result!, account(), now)).toEqual({
      action: "skip", reason: "Market state is missing or stale",
    });
  }
});

it("does not add database reads for an already fresh scan snapshot", async () => {
  const snapshot = market();
  const query = vi.fn();
  expect(await currentObservedMarket({ query } as any, { token: snapshot.token, snapshot }, 30, now)).toEqual(snapshot);
  expect(query).not.toHaveBeenCalled();
});
