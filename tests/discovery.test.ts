import { expect, it } from "vitest";
import { discoveryCandidates } from "../server/discovery";
import { DEFAULT_CONFIG } from "../shared/config";
it("Early Bird considers all token ages while retaining holdings first", () => {
  const rows = [
    { token: "old", launched_at: 0 },
    { token: "new", launched_at: 9990 },
    { token: "eligible", launched_at: 9900 },
  ];
  expect(
    discoveryCandidates(
      rows,
      [{ token: "old" }],
      [],
      DEFAULT_CONFIG,
      10000,
    ).map((m) => m.token),
  ).toEqual(["old", "new", "eligible"]);
});
it("rotates rejected markets and prioritizes holdings over new opportunities", () => {
  const rows = [
    { token: "seen", launched_at: 100 },
    { token: "fresh", launched_at: 100 },
    { token: "holding", launched_at: 100 },
  ];
  expect(
    discoveryCandidates(
      rows,
      [{ token: "holding" }],
      [
        { token: "seen", checked: 50 },
        { token: "holding", checked: 80 },
      ],
      DEFAULT_CONFIG,
      1000,
    ).map((m) => m.token),
  ).toEqual(["holding", "fresh", "seen"]);
});
it("does not silently impose Early Bird age rules on other strategies", () => {
  expect(
    discoveryCandidates(
      [{ token: "old", launched_at: 0 }],
      [],
      [],
      { ...DEFAULT_CONFIG, plan: "Trend Rider" },
      999999,
    ),
  ).toHaveLength(1);
});
