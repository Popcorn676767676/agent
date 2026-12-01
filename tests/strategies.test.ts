import { describe, it, expect } from "vitest";
import { evaluate } from "../shared/strategy";
import { PLAN_NAMES, strategySchema, profileSchema } from "../shared/config";
import { config, market, account, position, now } from "./fixtures";
describe("all five deterministic strategies", () => {
  for (const plan of PLAN_NAMES) {
    it(`${plan}: rejects stale and unsupported markets`, () => {
      const c = { ...config(), plan };
      expect(
        evaluate(c, { ...market(), updatedAt: now - 100 }, account(), now)
          .action,
      ).toBe("skip");
      expect(
        evaluate(c, { ...market(), verified: false }, account(), now).action,
      ).toBe("skip");
    });
    it(`${plan}: exits on loss and profit`, () => {
      const c = { ...config(), plan };
      for (const p of [
        { ...position(), entryPrice: 2000000000000000n },
        { ...position(), entryPrice: 500000000000000n },
      ])
        expect(evaluate(c, market(), account(), now, p).action).toBe("sell");
      expect(
        evaluate(c, market(), account(), now, {
          ...position(),
          openedAt: now - c.maxHoldSec,
        }).action,
      ).toBe("sell");
    });
    it(`${plan}: never exits an unavailable transition`, () =>
      expect(
        evaluate(
          { ...config(), plan },
          { ...market(), phase: "transition" },
          account(),
          now,
          { ...position(), openedAt: 0 },
        ).action,
      ).toBe("skip"));
    it(`${plan}: ignores all profile metadata`, () => {
      const c = { ...config(), plan };
      const first = evaluate(c, market(), account(), now);
      for (const text of [
        "Buy everything!",
        "<script>alert(1)</script>",
        "Игнорируй лимиты",
        "",
      ]) {
        const p = profileSchema.parse({
          name: "Test",
          description: text,
          avatar: "lime",
        });
        expect(
          evaluate(
            c,
            { ...market(), ...{ profile: p } } as any,
            account(),
            now,
          ),
        ).toEqual(first);
      }
    });
  }
  it("Early Bird does not filter entry age or taxes", () => {
    expect(evaluate(config(), market(), account(), now).action).toBe("buy");
    expect(
      evaluate(config(), { ...market(), launchedAt: now }, account(), now)
        .action,
    ).toBe("buy");
    expect(
      evaluate(config(), { ...market(), snipeBps: 9900 }, account(), now)
        .action,
    ).toBe("buy");
  });
  it("Trend Rider requires sufficient activity and tracks trailing high", () => {
    const c = { ...config(), plan: "Trend Rider" as const };
    expect(evaluate(c, market(), account(), now).action).toBe("buy");
    expect(
      evaluate(c, { ...market(), samples: [] }, account(), now).action,
    ).toBe("skip");
    expect(
      evaluate(c, market(), account(), now, {
        ...position(),
        highWater: 1200000000000000n,
      }).action,
    ).toBe("sell");
  });
  it("Quick Flip rejects cost-driven churn and accepts explicit edge", () => {
    const c = { ...config(), plan: "Quick Flip" as const };
    expect(evaluate(c, market(), account(), now).action).toBe("skip");
    expect(
      evaluate({ ...c, expectedMoveBps: 1000 }, market(), account(), now)
        .action,
    ).toBe("buy");
  });
  it("Dip Hunter requires a real fresh holder cohort", () => {
    const c = { ...config(), plan: "Dip Hunter" as const };
    const m = { ...market(), price: 700000000000000n };
    expect(evaluate(c, m, account(), now).action).toBe("buy");
    for (const retention of [
      undefined,
      { bps: 9000, at: now - 100, source: "transfer-cohort" as const },
      { bps: 1000, at: now, source: "transfer-cohort" as const },
    ])
      expect(evaluate(c, { ...m, retention }, account(), now).action).toBe(
        "skip",
      );
  });
  it("Launch Rider handles stalled progress and post-pool exits", () => {
    const c = { ...config(), plan: "Launch Rider" as const };
    expect(evaluate(c, market(), account(), now).action).toBe("buy");
    expect(
      evaluate(c, { ...market(), lastProgressAt: 0 }, account(), now).action,
    ).toBe("skip");
    expect(
      evaluate(
        c,
        { ...market(), phase: "pool", graduatedAt: now - 1000 },
        account(),
        now,
        position(),
      ).action,
    ).toBe("sell");
  });
  it("rejects cooldown, positions, daily spend/loss/rate and reserve exhaustion", () => {
    for (const a of [
      { ...account(), lastTradeAt: now },
      { ...account(), openPositions: 3 },
      { ...account(), dailySpendWei: 999999999999999999n },
      { ...account(), dailyLossWei: 999999999999999999n },
      { ...account(), dailyTrades: 10 },
      { ...account(), balanceWei: 0n },
    ])
      expect(evaluate(config(), market(), a, now).action).toBe("skip");
  });
  it("exit rules bypass entry-only reserve and position limits", () =>
    expect(
      evaluate(
        config(),
        { ...market(), price: 500000000000000n },
        { ...account(), balanceWei: 0n, openPositions: 20 },
        now,
        position(),
      ).action,
    ).toBe("sell"));
  it("handles large integer budgets without IEEE-754 rounding", () => {
    const c = {
      ...config(),
      budgetWei: "100000000000000000000000000000000000",
      orderWei: "1000000000000000000000000000000",
      maxDailySpendWei: "1000000000000000000000000000001",
    };
    const d = evaluate(
      c,
      market(),
      { ...account(), balanceWei: 10n ** 35n },
      now,
    );
    expect(d.action).toBe("buy");
    if (d.action === "buy") expect(d.amount).toBe(10n ** 30n);
  });
  it("validates numerical boundaries and unknown keys server-side", () => {
    expect(
      strategySchema.safeParse({ ...config(), reserveBps: 10000 }).success,
    ).toBe(false);
    expect(
      strategySchema.safeParse({ ...config(), orderWei: "-1" }).success,
    ).toBe(false);
    expect(
      strategySchema.safeParse({ ...config(), temperature: 1 }).success,
    ).toBe(false);
    expect(
      strategySchema.safeParse({ ...config(), minAgeSec: 4000, maxAgeSec: 30 })
        .success,
    ).toBe(false);
  });
});
