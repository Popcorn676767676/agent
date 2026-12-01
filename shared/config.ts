import { z } from "zod";
export const PLAN_NAMES = [
  "Early Bird",
  "Trend Rider",
  "Quick Flip",
  "Dip Hunter",
  "Launch Rider",
] as const;
export type Plan = (typeof PLAN_NAMES)[number];
const integer = (min: number, max: number) =>
  z.number().int().min(min).max(max);
const wei = z.string().regex(/^(0|[1-9][0-9]{0,35})$/);
export const strategySchema = z
  .object({
    plan: z.enum(PLAN_NAMES),
    orderWei: wei.refine((v) => BigInt(v) > 0n),
    budgetWei: wei.refine((v) => BigInt(v) > 0n),
    reserveBps: integer(0, 9500),
    maxPositions: integer(1, 20),
    maxDailyTrades: integer(1, 100),
    maxSlippageBps: integer(1, 1000),
    maxImpactBps: integer(1, 2000),
    maxFeeBps: integer(0, 2000),
    maxDailySpendWei: wei,
    maxDailyLossWei: wei,
    minLiquidityWei: wei,
    maxGasWei: wei,
    staleAfterSec: integer(5, 300),
    cooldownSec: integer(1, 86400),
    maxHoldSec: integer(60, 2592000),
    minAgeSec: integer(5, 2592000),
    maxAgeSec: integer(6, 31536000),
    lookbackSec: integer(60, 86400),
    minSamples: integer(3, 1000),
    minVolumeWei: wei,
    minTrades: integer(1, 100000),
    momentumBps: integer(1, 10000),
    trailingBps: integer(1, 5000),
    takeProfitBps: integer(1, 50000),
    stopLossBps: integer(1, 9000),
    dipBps: integer(1, 9000),
    minRetentionBps: integer(1, 10000),
    minNetEdgeBps: integer(1, 5000),
    expectedMoveBps: integer(1, 10000),
    graduationMinBps: integer(1, 9999),
    graduationMaxBps: integer(2, 10000),
    stallSec: integer(60, 604800),
    postGraduationHoldSec: integer(60, 604800),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (BigInt(v.maxDailySpendWei) > BigInt(v.budgetWei))
      ctx.addIssue({
        code: "custom",
        message: "Daily spending must not exceed the total budget",
        path: ["maxDailySpendWei"],
      });
    if (BigInt(v.orderWei) > BigInt(v.maxDailySpendWei))
      ctx.addIssue({
        code: "custom",
        message: "Purchase amount must not exceed daily spending",
        path: ["orderWei"],
      });
    if (BigInt(v.orderWei) > BigInt(v.budgetWei))
      ctx.addIssue({
        code: "custom",
        message: "Order must not exceed the budget",
        path: ["orderWei"],
      });
    if (v.minAgeSec >= v.maxAgeSec)
      ctx.addIssue({
        code: "custom",
        message: "Maximum age must exceed minimum age",
        path: ["maxAgeSec"],
      });
    if (v.graduationMinBps >= v.graduationMaxBps)
      ctx.addIssue({
        code: "custom",
        message: "Graduation window is reversed",
        path: ["graduationMaxBps"],
      });
  });
export type StrategyConfig = z.infer<typeof strategySchema>;
// Early Bird has fixed exits, including for configurations saved before this
// behavior was introduced. Do not rewrite saved configs or their wallet hashes.
export function strategyExitLimits(config: StrategyConfig) {
  return config.plan === "Early Bird"
    ? { stopLossBps: 500, takeProfitBps: 1000 }
    : { stopLossBps: config.stopLossBps, takeProfitBps: config.takeProfitBps };
}
export const profileSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    description: z.string().max(500),
    avatar: z.union([
      z.enum(["lime", "lavender", "peach", "mint"]),
      z
        .string()
        .max(180000)
        .regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/),
    ]),
  })
  .strict();
export type Profile = z.infer<typeof profileSchema>;
export const agentInput = z
  .object({ profile: profileSchema, config: strategySchema })
  .strict();
// Engineering fixtures only. Every field is editable; no preset authorizes execution.
export const DEFAULT_CONFIG: StrategyConfig = {
  plan: "Early Bird",
  orderWei: "1000000000000000",
  budgetWei: "20000000000000000",
  reserveBps: 1000,
  maxPositions: 3,
  maxDailyTrades: 10,
  maxSlippageBps: 100,
  maxImpactBps: 200,
  maxFeeBps: 500,
  maxDailySpendWei: "5000000000000000",
  maxDailyLossWei: "2000000000000000",
  minLiquidityWei: "1000000000000000000",
  maxGasWei: "100000000000000",
  staleAfterSec: 30,
  cooldownSec: 60,
  maxHoldSec: 3600,
  minAgeSec: 30,
  maxAgeSec: 3600,
  lookbackSec: 300,
  minSamples: 5,
  minVolumeWei: "100000000000000000",
  minTrades: 5,
  momentumBps: 300,
  trailingBps: 500,
  takeProfitBps: 1500,
  stopLossBps: 700,
  dipBps: 1000,
  minRetentionBps: 8000,
  minNetEdgeBps: 100,
  expectedMoveBps: 500,
  graduationMinBps: 8000,
  graduationMaxBps: 9800,
  stallSec: 1800,
  postGraduationHoldSec: 900,
};
export const STATES = [
  "draft",
  "awaiting authorization",
  "unfunded",
  "paused",
  "active",
  "error",
  "archived",
] as const;
export type AgentState = (typeof STATES)[number];
export interface Agent {
  id: string;
  owner: string;
  profile: Profile;
  config: StrategyConfig;
  version: number;
  status: AgentState;
  wallet: string | null;
  created_at: string;
  updated_at: string;
  last_data_at: string | null;
  error: string | null;
}
export const PLAN_COPY: Record<Plan, string> = {
  "Early Bird":
    "Discover fresh launches. Enter only when age, liquidity, taxes and price impact meet your limits.",
  "Trend Rider":
    "Follow measured momentum, backed by activity. Protect positions with a trailing exit.",
  "Quick Flip":
    "Look for short opportunities after accounting for the full cost of entry and exit.",
  "Dip Hunter":
    "Watch for a defined pullback with liquidity, activity and verified holder retention.",
  "Launch Rider":
    "Track progress toward graduation and manage the transition from curve to pool.",
};
