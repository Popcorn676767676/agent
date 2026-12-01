import { describe, it, expect } from "vitest";
import { DEFAULT_CONFIG, strategySchema } from "../shared/config";
import { correctSetting } from "../shared/editable-settings";
describe("editable review settings", () => {
  it("defaults new agents to a minute without changing history requirements", () => {
    expect(DEFAULT_CONFIG.cooldownSec).toBe(60);
    expect(DEFAULT_CONFIG.lookbackSec).toBe(300);
  });
  it("converts minutes and percentages to engine units", () => {
    expect(correctSetting("cooldownSec", "2,5", DEFAULT_CONFIG).value).toBe(
      150,
    );
    expect(correctSetting("stopLossBps", "7.5", DEFAULT_CONFIG).value).toBe(
      750,
    );
  });
  it("repairs nonnumeric and out-of-range entries", () => {
    expect(correctSetting("cooldownSec", "oops", DEFAULT_CONFIG)).toMatchObject(
      { value: 60, corrected: true },
    );
    expect(correctSetting("cooldownSec", "99999", DEFAULT_CONFIG).value).toBe(
      86400,
    );
    expect(correctSetting("maxPositions", "-4", DEFAULT_CONFIG).value).toBe(1);
    expect(correctSetting("orderWei", "-1", DEFAULT_CONFIG).value).toBe(
      DEFAULT_CONFIG.orderWei,
    );
  });
  it("preserves ordered windows and untouched protections", () => {
    for (const [field, raw] of [
      ["minAgeSec", "999999"],
      ["maxAgeSec", "1"],
      ["graduationMinBps", "100"],
      ["graduationMaxBps", "1"],
    ] as const) {
      const next = {
        ...DEFAULT_CONFIG,
        [field]: correctSetting(field, raw, DEFAULT_CONFIG).value,
      };
      expect(strategySchema.safeParse(next).success).toBe(true);
      expect(next.stopLossBps).toBe(DEFAULT_CONFIG.stopLossBps);
    }
  });
});
