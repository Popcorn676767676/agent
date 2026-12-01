// Unused gas is not spent. Reserve room for state changes between estimate and
// signing, while keeping the owner's maximum total gas cost unchanged.
export function boundedGas(estimate: bigint, maxFee: bigint, budget: bigint) {
  if (estimate <= 0n || maxFee <= 0n || estimate * maxFee > budget)
    throw new Error("Simulated gas exceeds the configured maximum");
  const cap = budget / maxFee;
  const buffered = (estimate * 120n + 99n) / 100n;
  return buffered < cap ? buffered : cap;
}
export const SIMULATION_REJECTED =
  "Transaction simulation rejected; refresh market state";
