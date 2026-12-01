import { expect, it } from "vitest";
import {
  evaluate,
  quoteLimitsAllowed,
  entryLiquidityAllowed,
} from "../shared/strategy";
import { strategyExitLimits } from "../shared/config";
import { strategySettingEditable } from "../shared/editable-settings";
import { collectionTargets } from "../server/market-collector";
import { config, market, account, position, now } from "./fixtures";
import { d1Fixture } from "./d1-fixture";
import { settleFill } from "../server/worker";

it("anchors Early Bird exits to confirmed purchase fills while preserving gas in PnL", async () => {
  const { db } = await d1Fixture();
  try {
    for (const plan of ["Early Bird", "Trend Rider"] as const) {
      await db.query(
        "INSERT INTO agents(id,owner,profile,config,status) VALUES($1,'owner','{}',$2,'active')",
        [plan, JSON.stringify({ ...config(), plan })],
      );
      await db.query(
        "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES($1,$1,1,$1,'token','buy','submitted','{}')",
        [plan],
      );
      const tx = { id: plan, agent_id: plan, token: "token", side: "buy" };
      const fill = {
        tokens: 10n ** 18n,
        quote: 10n ** 15n,
        fees: 0n,
        gas: 10n ** 14n,
      };
      await settleFill(db, tx, fill, {});
      await settleFill(db, tx, fill, {});
      const p = (
        await db.query("SELECT * FROM positions WHERE agent_id=$1", [plan])
      ).rows[0];
      expect(p.cost_wei).toBe("1100000000000000");
      expect(p.entry_price).toBe(
        plan === "Early Bird" ? "1000000000000000" : "1100000000000000",
      );
      expect(
        (await db.query("SELECT * FROM fills WHERE agent_id=$1", [plan])).rows,
      ).toHaveLength(1);
      if (plan === "Early Bird") {
        const held = {
          ...position(),
          entryPrice: BigInt(p.entry_price),
          costWei: BigInt(p.cost_wei),
        };
        expect(evaluate(config(), market(), account(), now, held).action).toBe(
          "hold",
        );
        for (const [price, reason] of [
          [950000000000000n, "Loss trigger reached"],
          [1100000000000000n, "Take-profit trigger reached"],
        ] as const) {
          expect(
            evaluate(config(), { ...market(), price }, account(), now, held),
          ).toMatchObject({ action: "sell", reason });
        }
      }
    }
  } finally {
    await db.close();
  }
});

it.each(["curve", "pool"] as const)(
  "Early Bird buys any tradable %s token without entry signals",
  (phase) => {
    for (const launchedAt of [now, now - 99999999]) {
      const m = {
        ...market(),
        phase,
        launchedAt,
        liquidity: 0n,
        feeBps: 900,
        snipeBps: 900,
        impactBps: 900,
        samples: [],
        retention: undefined,
      };
      expect(evaluate(config(), m, account(), now)).toMatchObject({
        action: "buy",
        amount: BigInt(config().orderWei),
      });
      expect(entryLiquidityAllowed(config(), m.liquidity)).toBe(true);
      expect(quoteLimitsAllowed(config(), 1800, 1800n)).toBe(true);
    }
  },
);

it.each([
  [949999999999999n, "sell", "Loss trigger reached"],
  [950000000000000n, "sell", "Loss trigger reached"],
  [950000000000001n, "hold", "Position remains within exit rules"],
  [1000000000000000n, "hold", "Position remains within exit rules"],
  [1099999999999999n, "hold", "Position remains within exit rules"],
  [1100000000000000n, "sell", "Take-profit trigger reached"],
  [1100000000000001n, "sell", "Take-profit trigger reached"],
])(
  "Early Bird evaluates price %s at exact fixed boundaries",
  (price, action, reason) => {
    // Legacy configs still use 5% / 10% before the fixed three-minute exit.
    const c = {
      ...config(),
      stopLossBps: 700,
      takeProfitBps: 1500,
      maxHoldSec: 60,
    };
    const before = JSON.stringify(c);
    const p = { ...position(), openedAt: now - 100, highWater: 10n ** 18n };
    const d = evaluate(c, { ...market(), price }, account(), now, p);
    expect(d).toMatchObject({ action, reason });
    if (d.action === "sell") expect(d.amount).toBe(p.quantity);
    expect(JSON.stringify(c)).toBe(before);
  },
);

it("keeps execution availability and spending limits for Early Bird", () => {
  for (const m of [
    { ...market(), verified: false },
    { ...market(), nativeQuote: false },
    { ...market(), updatedAt: now - 100 },
    { ...market(), price: 0n },
    { ...market(), phase: "recovery" as const },
    { ...market(), phase: "transition" as const },
    { ...market(), readyToGraduate: true },
    { ...market(), gasWei: BigInt(config().maxGasWei) + 1n },
  ])
    expect(evaluate(config(), m, account(), now).action).toBe("skip");
  for (const a of [
    { ...account(), balanceWei: 0n },
    { ...account(), lastTradeAt: now },
    { ...account(), openPositions: config().maxPositions },
    { ...account(), dailyTrades: config().maxDailyTrades },
    { ...account(), dailySpendWei: BigInt(config().maxDailySpendWei) },
    { ...account(), dailyLossWei: BigInt(config().maxDailyLossWei) },
  ])
    expect(evaluate(config(), market(), a, now).action).toBe("skip");
});

it("other strategies retain configurable exit, liquidity and quote limits", () => {
  const c = {
    ...config(),
    plan: "Quick Flip" as const,
    stopLossBps: 700,
    takeProfitBps: 1500,
  };
  expect(strategyExitLimits(c)).toEqual({
    stopLossBps: 700,
    takeProfitBps: 1500,
  });
  expect(entryLiquidityAllowed(c, 0n)).toBe(false);
  expect(quoteLimitsAllowed(c, 1800, 1800n)).toBe(false);
  expect(
    evaluate(
      c,
      { ...market(), price: 950000000000000n },
      account(),
      now,
      position(),
    ).action,
  ).toBe("hold");
  expect(
    evaluate(
      c,
      { ...market(), price: 1100000000000000n },
      account(),
      now,
      position(),
    ).action,
  ).toBe("hold");
});

it("does not let Early Bird discovery displace watched positions or history-based strategies", () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({
    token: `token${i}`,
    launched_at: 0,
    snapshot: { liquidity: config().minLiquidityWei, updatedAt: i },
  }));
  expect(
    collectionTargets(
      rows,
      [{ config: config() } as any],
      [{ token: "token399" }],
      "watch",
    ).map((m) => m.token),
  ).toEqual(["token399"]);
  expect(
    collectionTargets(rows, [{ config: config() } as any], [], "discovery"),
  ).toHaveLength(4);
  expect(
    collectionTargets(
      rows,
      [{ config: { ...config(), plan: "Trend Rider" } } as any],
      [],
      "watch",
    ),
  ).toHaveLength(400);
});

it("shows effective fixed exits without offering inactive Early Bird settings", () => {
  expect(strategyExitLimits(config())).toEqual({
    stopLossBps: 500,
    takeProfitBps: 1000,
  });
  for (const field of [
    "stopLossBps",
    "takeProfitBps",
    "minAgeSec",
    "maxAgeSec",
    "maxHoldSec",
    "minLiquidityWei",
  ] as const) {
    expect(strategySettingEditable(config(), field)).toBe(false);
    expect(
      strategySettingEditable({ ...config(), plan: "Quick Flip" }, field),
    ).toBe(true);
  }
  expect(strategySettingEditable(config(), "orderWei")).toBe(true);
  expect(strategySettingEditable(config(), "maxGasWei")).toBe(true);
});
