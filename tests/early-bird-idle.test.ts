import { expect, it } from "vitest";
import { evaluate } from "../shared/strategy";
import { config, market, account, position, now } from "./fixtures";

it.each([179, 180, 181, 600])("Early Bird exits at 180 seconds of holding: age %s", age => {
  const held = { ...position(), openedAt: now - age };
  const decision = evaluate({ ...config(), maxHoldSec: 99999 }, market(), account(), now, held);
  if (age < 180) expect(decision.action).toBe("hold");
  else expect(decision).toMatchObject({action: "sell", amount: held.quantity, reason: "Early Bird three-minute holding limit reached"});
});
it("closes after three minutes even when price is moving and sample history is absent", () => {
  const held = { ...position(), openedAt: now - 180 };
  for (const price of [held.entryPrice * 98n / 100n, held.entryPrice * 103n / 100n]) {
    expect(evaluate(config(), {...market(), price, samples: []}, account(), now, held).action).toBe("sell");
  }
});
it("keeps stop and take precedence and still refuses stale execution data", () => {
  const held = {...position(), openedAt: now - 180};
  for (const age of [60, 180]) {
    for (const price of [held.entryPrice * 95n / 100n, held.entryPrice * 110n / 100n]) {
      expect(evaluate(config(), {...market(), price}, account(), now, {...held,openedAt:now-age}).reason).toMatch(/Loss trigger|Take-profit/);
    }
  }
  expect(evaluate(config(), {...market(), updatedAt: now - 100}, account(), now, held).action).toBe("skip");
});
it.each(["Trend Rider", "Quick Flip", "Dip Hunter", "Launch Rider"] as const)("does not impose the Early Bird timer on %s", plan => {
  expect(evaluate({...config(), plan, maxHoldSec: 3600}, market(), account(), now, {...position(), openedAt:now-180}).action).toBe("hold");
});
