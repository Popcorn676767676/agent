import { strategyExitLimits, type StrategyConfig, type Plan } from "./config";
export type Phase = "curve" | "transition" | "pool" | "recovery";
export interface Sample {
  time: number;
  price: bigint;
  volume: bigint;
  trades: number;
}
export interface Market {
  token: string;
  verified: boolean;
  nativeQuote: boolean;
  phase: Phase;
  readyToGraduate: boolean;
  updatedAt: number;
  launchedAt: number;
  price: bigint;
  liquidity: bigint;
  feeBps: number;
  snipeBps: number;
  impactBps: number;
  gasWei: bigint;
  exitCostBps: number;
  progressBps: number;
  lastProgressAt: number;
  graduatedAt?: number;
  samples: Sample[];
  retention?: { bps: number; at: number; source: "transfer-cohort" };
}
export interface Position {
  token: string;
  quantity: bigint;
  costWei: bigint;
  entryPrice: bigint;
  highWater: bigint;
  openedAt: number;
}
export interface Account {
  balanceWei: bigint;
  openPositions: number;
  dailySpendWei: bigint;
  dailyLossWei: bigint;
  dailyTrades: number;
  lastTradeAt: number;
}
export type Decision =
  | { action: "skip" | "hold"; reason: string; highWater?: bigint }
  | { action: "buy"; reason: string; amount: bigint }
  | { action: "sell"; reason: string; amount: bigint; highWater: bigint };
export const bpsChange = (current: bigint, reference: bigint) =>
  reference > 0n ? ((current - reference) * 10000n) / reference : 0n;
const no = (reason: string): Decision => ({ action: "skip", reason });
export function history(c: StrategyConfig, m: Market, now: number) {
  const all = m.samples
    .filter((s) => s.time <= now && s.time >= now - c.lookbackSec)
    .sort((a, b) => a.time - b.time);
  if (
    all.length < c.minSamples ||
    !all.length ||
    all[0].time > now - c.lookbackSec + Math.min(30, c.lookbackSec / 10) ||
    all.some((s) => s.price <= 0n) ||
    now - all.at(-1)!.time > c.staleAfterSec
  )
    return null;
  return {
    first: all[0].price,
    high: all.reduce((p, s) => (s.price > p ? s.price : p), 0n),
    volume: all.reduce((a, s) => a + s.volume, 0n),
    trades: all.reduce((a, s) => a + s.trades, 0),
  };
}
type Signal = (c: StrategyConfig, m: Market, now: number) => string | null;
// Any tradable supported token is eligible. Availability, fresh quotes and
// wallet spending limits are checked separately from strategy signals.
export const earlyBird: Signal = () => null;

export function entryLiquidityAllowed(c: StrategyConfig, liquidity: bigint) {
  return c.plan === "Early Bird" || liquidity >= BigInt(c.minLiquidityWei);
}

export function quoteLimitsAllowed(
  c: StrategyConfig,
  feeBps: number,
  impactBps: bigint,
) {
  return (
    c.plan === "Early Bird" ||
    (feeBps <= c.maxFeeBps && impactBps <= BigInt(c.maxImpactBps + c.maxFeeBps))
  );
}
export const trendRider: Signal = (c, m, now) => {
  const h = history(c, m, now);
  return !h
    ? "Insufficient fresh lookback data"
    : h.volume < BigInt(c.minVolumeWei) || h.trades < c.minTrades
      ? "Activity does not confirm momentum"
      : bpsChange(m.price, h.first) < BigInt(c.momentumBps)
        ? "Momentum is below the trigger"
        : null;
};
export const quickFlip: Signal = (c, m, now) => {
  const h = history(c, m, now);
  if (!h) return "Insufficient fresh lookback data";
  if (h.trades < c.minTrades || h.volume < BigInt(c.minVolumeWei))
    return "Market activity is below the threshold";
  const gasBps = (m.gasWei * 2n * 10000n) / BigInt(c.orderWei);
  return BigInt(
    c.expectedMoveBps -
      m.feeBps -
      m.snipeBps -
      m.exitCostBps -
      m.impactBps * 2 -
      c.maxSlippageBps * 2,
  ) -
    gasBps <
    BigInt(c.minNetEdgeBps)
    ? "Expected move does not cover round-trip costs and minimum net edge"
    : null;
};
export const dipHunter: Signal = (c, m, now) => {
  const h = history(c, m, now);
  if (!h) return "Insufficient fresh lookback data";
  if (
    !m.retention ||
    m.retention.source !== "transfer-cohort" ||
    now - m.retention.at > c.staleAfterSec ||
    m.retention.at > now
  )
    return "Holder-retention data is missing or stale";
  if (m.retention.bps < c.minRetentionBps)
    return "Holder retention is below the limit";
  if (h.volume < BigInt(c.minVolumeWei) || h.trades < c.minTrades)
    return "Activity is below the threshold";
  return -bpsChange(m.price, h.high) < BigInt(c.dipBps)
    ? "Drawdown from lookback high is below the trigger"
    : null;
};
export const launchRider: Signal = (c, m, now) =>
  m.phase !== "curve"
    ? "New Launch Rider entries require the curve phase"
    : m.progressBps < c.graduationMinBps || m.progressBps > c.graduationMaxBps
      ? "Outside the pre-graduation window"
      : now - m.lastProgressAt > c.stallSec
        ? "Graduation progress has stalled"
        : null;
export const strategies: Record<Plan, Signal> = {
  "Early Bird": earlyBird,
  "Trend Rider": trendRider,
  "Quick Flip": quickFlip,
  "Dip Hunter": dipHunter,
  "Launch Rider": launchRider,
};
export function evaluate(
  c: StrategyConfig,
  m: Market,
  a: Account,
  now: number,
  p?: Position,
): Decision {
  if (!m.verified || !m.nativeQuote)
    return no("Unsupported or unverified PONS deployment / quote asset");
  if (m.updatedAt > now || now - m.updatedAt > c.staleAfterSec || m.price <= 0n)
    return no("Market state is missing or stale");
  if (m.phase === "recovery")
    return no("Recovery phase: normal execution unavailable");
  if (m.phase === "transition" || m.readyToGraduate)
    return no("Graduation transition: trades unavailable; position retained");
  if (p) {
    const highWater = m.price > p.highWater ? m.price : p.highWater;
    const exits = strategyExitLimits(c);
    let reason = "";
    // Compare integer ratios directly so rounding never moves an exit boundary.
    if (m.price * 10000n <= p.entryPrice * BigInt(10000 - exits.stopLossBps))
      reason = "Loss trigger reached";
    else if (
      m.price * 10000n >=
      p.entryPrice * BigInt(10000 + exits.takeProfitBps)
    )
      reason = "Take-profit trigger reached";
    else if (
      c.plan === "Trend Rider" &&
      -bpsChange(m.price, highWater) >= BigInt(c.trailingBps)
    )
      reason = "Trailing exit triggered";
    else if (c.plan === "Early Bird" && now - p.openedAt >= 180)
      reason = "Early Bird three-minute holding limit reached";
    else if (c.plan !== "Early Bird" && now - p.openedAt >= c.maxHoldSec)
      reason = "Maximum holding time reached";
    else if (c.plan === "Launch Rider" && m.phase === "curve" && now - m.lastProgressAt >= c.stallSec)
      reason = "Graduation stalled";
    else if (c.plan === "Launch Rider" && m.phase === "pool" && m.graduatedAt && now - m.graduatedAt >= c.postGraduationHoldSec)
      reason = "Post-graduation holding window complete";
    return reason
      ? { action: "sell", reason, amount: p.quantity, highWater }
      : {
          action: "hold",
          reason: "Position remains within exit rules",
          highWater,
        };
  }
  if (!entryLiquidityAllowed(c, m.liquidity))
    return no("Available liquidity is below the limit");
  if (c.plan !== "Early Bird" && m.feeBps + m.snipeBps > c.maxFeeBps)
    return no("Current fees and recipient opening tax exceed the limit");
  if (
    (c.plan !== "Early Bird" && m.impactBps > c.maxImpactBps) ||
    m.gasWei > BigInt(c.maxGasWei)
  )
    return no("Price impact or gas exceeds the limit");
  if (a.openPositions >= c.maxPositions) return no("Maximum positions reached");
  if (a.dailyTrades >= c.maxDailyTrades)
    return no("Daily transaction-rate limit reached");
  if (now - a.lastTradeAt < c.cooldownSec)
    return no("Cooldown is still active");
  if (a.dailyLossWei >= BigInt(c.maxDailyLossWei))
    return no("Daily loss limit reached");
  const signal = strategies[c.plan](c, m, now);
  if (signal) return no(signal);
  const floor = (BigInt(c.budgetWei) * BigInt(c.reserveBps)) / 10000n;
  const available = a.balanceWei - floor - BigInt(c.maxGasWei);
  const daily = BigInt(c.maxDailySpendWei) - a.dailySpendWei;
  const amount = [BigInt(c.orderWei), available, daily].reduce((x, y) =>
    x < y ? x : y,
  );
  if (amount <= 0n)
    return no(
      "Reserve, gas allowance or daily spending limit leaves no budget",
    );
  return {
    action: "buy",
    reason: `${c.plan}: all configured entry rules satisfied`,
    amount,
  };
}
