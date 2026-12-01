import type { StrategyConfig } from "../shared/config";
// Held positions always precede entries. Rotate checks so one rejected market
// cannot monopolize each scan. Early Bird does not restrict launch age.
export function discoveryCandidates(
  markets: any[],
  positions: any[],
  checks: any[],
  _config: StrategyConfig,
  _now: number,
) {
  const held = new Set(positions.map((p) => String(p.token).toLowerCase()));
  const checked = new Map(
    checks.map((c) => [String(c.token).toLowerCase(), Number(c.checked)]),
  );
  return [...markets].sort(
    (a, b) =>
      Number(held.has(String(b.token).toLowerCase())) -
        Number(held.has(String(a.token).toLowerCase())) ||
      (checked.get(String(a.token).toLowerCase()) || 0) -
        (checked.get(String(b.token).toLowerCase()) || 0),
  );
}
