import { DEFAULT_CONFIG, type StrategyConfig } from "../shared/config";
import type { Market, Account, Position } from "../shared/strategy";
export const now = 1700000000;
export const config = (): StrategyConfig => ({ ...DEFAULT_CONFIG });
export const market = (): Market => ({
  token: "0x0000000000000000000000000000000000000001",
  verified: true,
  nativeQuote: true,
  phase: "curve",
  readyToGraduate: false,
  updatedAt: now,
  launchedAt: now - 300,
  price: 1000000000000000n,
  liquidity: 2000000000000000000n,
  feeBps: 100,
  snipeBps: 0,
  impactBps: 20,
  gasWei: 1000000000000n,
  exitCostBps: 100,
  progressBps: 9000,
  lastProgressAt: now,
  samples: Array.from({ length: 6 }, (_, i) => ({
    time: now - 300 + i * 60,
    price: 900000000000000n + BigInt(i) * 20000000000000n,
    volume: 100000000000000000n,
    trades: 5,
  })),
  retention: { bps: 9000, at: now, source: "transfer-cohort" },
});
export const account = (): Account => ({
  balanceWei: 20000000000000000n,
  openPositions: 0,
  dailySpendWei: 0n,
  dailyLossWei: 0n,
  dailyTrades: 0,
  lastTradeAt: 0,
});
export const position = (): Position => ({
  token: market().token,
  quantity: 1000000000000000000n,
  costWei: 1000000000000000n,
  entryPrice: 1000000000000000n,
  highWater: 1000000000000000n,
  openedAt: now - 100,
});
