import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, strategySchema } from "../shared/config";
import {
  suggestSetupSettings,
  walletPolicyProblem,
} from "../shared/setup-settings";

describe("budget compatibility", () => {
  it("repairs the small-budget draft without changing reserve or execution protections", () => {
    const input = {
      ...DEFAULT_CONFIG,
      budgetWei: "200000000000000",
      orderWei: "10000000000000",
    };
    const result = suggestSetupSettings(input);
    expect(walletPolicyProblem(input)).toContain("Daily spending");
    expect(strategySchema.safeParse(input).success).toBe(false);
    expect(result.config.maxDailySpendWei).toBe(input.budgetWei);
    expect(result.config.maxDailyLossWei).toBe(input.budgetWei);
    expect(strategySchema.safeParse(result.config).success).toBe(true);
    expect(input.maxDailySpendWei).toBe(DEFAULT_CONFIG.maxDailySpendWei);
    expect(result.changes.map((c) => c.field)).toEqual([
      "maxDailySpendWei",
      "maxDailyLossWei",
    ]);
    expect(suggestSetupSettings(result.config).changes).toEqual([]);
  });
  it("keeps existing stricter daily limits when the total budget increases", () => {
    const input = { ...DEFAULT_CONFIG, budgetWei: "1000000000000000000" };
    expect(suggestSetupSettings(input).changes).toEqual([]);
  });
  it("proposes a compatible purchase amount while preserving the reserve", () => {
    const input = { ...DEFAULT_CONFIG, reserveBps: 5000, budgetWei: "200", orderWei: "300" };
    const { config } = suggestSetupSettings(input);
    expect(config.orderWei).toBe("100");
    expect(config.reserveBps).toBe(5000);
    expect(walletPolicyProblem(config)).toBeNull();
  });
  it("handles invalid numeric entries and never broadens loss protection", () => {
    const { config } = suggestSetupSettings({
      ...DEFAULT_CONFIG,
      orderWei: "-1",
      maxDailyTrades: 1000,
      minLiquidityWei: "0",
      maxDailyLossWei: "1",
    });
    expect(config.maxDailyTrades).toBe(100);
    expect(config.maxDailyLossWei).toBe("1");
    expect(strategySchema.safeParse(config).success).toBe(true);
  });
});
