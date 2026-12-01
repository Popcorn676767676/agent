import { formatEther, parseEther } from "viem";
import { strategySchema, type StrategyConfig } from "./config";

export type EditableStrategyField = Exclude<keyof StrategyConfig, "plan">;
// These fields belong to other strategies; Early Bird's exits are fixed.
const earlyBirdInactiveFields = new Set<EditableStrategyField>([
  "minLiquidityWei",
  "maxImpactBps",
  "maxFeeBps",
  "maxHoldSec",
  "minAgeSec",
  "maxAgeSec",
  "lookbackSec",
  "minSamples",
  "minVolumeWei",
  "minTrades",
  "momentumBps",
  "trailingBps",
  "takeProfitBps",
  "stopLossBps",
  "dipBps",
  "minRetentionBps",
  "minNetEdgeBps",
  "expectedMoveBps",
  "graduationMinBps",
  "graduationMaxBps",
  "stallSec",
  "postGraduationHoldSec",
]);
export function strategySettingEditable(
  config: StrategyConfig,
  field: EditableStrategyField,
) {
  return config.plan !== "Early Bird" || !earlyBirdInactiveFields.has(field);
}
export function displaySetting(
  field: EditableStrategyField,
  value: string | number,
) {
  if (field.endsWith("Wei")) return formatEther(BigInt(value));
  if (field === "cooldownSec") return String(Number(value) / 60);
  if (field.endsWith("Bps")) return String(Number(value) / 100);
  return String(value);
}

// Correct only the field being edited. Budget changes are still reviewed separately.
export function correctSetting(
  field: EditableStrategyField,
  raw: string,
  config: StrategyConfig,
) {
  let value: string | number = config[field];
  let corrected = false;
  try {
    const text = raw.trim().replace(",", ".");
    if (!/^-?\d+(?:\.\d+)?$/.test(text)) throw new Error("number");
    value = field.endsWith("Wei")
      ? parseEther(text).toString()
      : Number(text) *
        (field === "cooldownSec" ? 60 : field.endsWith("Bps") ? 100 : 1);
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("number");
      const rounded = Math.round(value);
      corrected = Math.abs(value - rounded) > 0.000001;
      value = rounded;
      const parsed = strategySchema.shape[field].safeParse(value);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          if (issue.code === "too_small")
            value = Math.max(Number(value), Number(issue.minimum));
          else if (issue.code === "too_big")
            value = Math.min(Number(value), Number(issue.maximum));
        }
        corrected = true;
      }
      if (field === "minAgeSec" && value >= config.maxAgeSec) {
        value = config.maxAgeSec - 1;
        corrected = true;
      }
      if (field === "maxAgeSec" && value <= config.minAgeSec) {
        value = config.minAgeSec + 1;
        corrected = true;
      }
      if (field === "graduationMinBps" && value >= config.graduationMaxBps) {
        value = config.graduationMaxBps - 1;
        corrected = true;
      }
      if (field === "graduationMaxBps" && value <= config.graduationMinBps) {
        value = config.graduationMinBps + 1;
        corrected = true;
      }
    }
    if (!strategySchema.shape[field].safeParse(value).success)
      throw new Error("range");
  } catch {
    value = config[field];
    corrected = true;
  }
  return { value, corrected, display: displaySetting(field, value) };
}
