import { DEFAULT_CONFIG, type StrategyConfig } from "./config";

// Suggestions only: callers must obtain confirmation before saving changes.
export function suggestSetupSettings(input: StrategyConfig) {
  const config = { ...input };
  const changes: {
    field: keyof StrategyConfig;
    before: string;
    after: string;
  }[] = [];
  function set(field: keyof StrategyConfig, value: string | number) {
    if (config[field] === value) return;
    changes.push({
      field,
      before: String(config[field]),
      after: String(value),
    });
    Object.assign(config, { [field]: value });
  }
  function wei(
    field: "budgetWei" | "orderWei" | "minLiquidityWei",
    positive: boolean,
  ) {
    const value = String(config[field]);
    if (!/^[0-9]{1,36}$/.test(value) || (positive && BigInt(value) === 0n))
      set(field, DEFAULT_CONFIG[field]);
  }
  wei("budgetWei", true);
  wei("orderWei", true);
  wei("minLiquidityWei", true);
  if (
    !Number.isInteger(config.maxDailyTrades) ||
    config.maxDailyTrades < 1 ||
    config.maxDailyTrades > 100
  )
    set(
      "maxDailyTrades",
      Number.isFinite(config.maxDailyTrades)
        ? Math.max(1, Math.min(100, Math.round(config.maxDailyTrades)))
        : DEFAULT_CONFIG.maxDailyTrades,
    );
  const budget = BigInt(config.budgetWei);
  const available = budget - (budget * BigInt(config.reserveBps)) / 10000n;
  if (BigInt(config.orderWei) > available)
    set("orderWei", available.toString());
  const order = BigInt(config.orderWei);
  const daily = BigInt(config.maxDailySpendWei);
  if (daily > budget) set("maxDailySpendWei", budget.toString());
  else if (daily < order) set("maxDailySpendWei", order.toString());
  // Lower excessive loss allowances; never increase an existing loss limit.
  if (BigInt(config.maxDailyLossWei) > budget)
    set("maxDailyLossWei", budget.toString());
  return { config, changes };
}

export function walletPolicyProblem(config: StrategyConfig) {
  if (BigInt(config.maxDailySpendWei) > BigInt(config.budgetWei))
    return "Daily spending exceeds your total budget. Review the suggested settings before creating or authorizing the wallet.";
  if (BigInt(config.orderWei) > BigInt(config.maxDailySpendWei))
    return "The purchase amount exceeds the daily spending limit. Review the suggested settings first.";
  return null;
}
