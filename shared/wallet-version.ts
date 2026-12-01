export const CURRENT_WALLET_VERSION = 4;
export const hasAgentGasDeposit = (version: number) =>
  version === 3 || version === 4;
export function walletExecutionProblem(version: number): string | null {
  if (version === CURRENT_WALLET_VERSION) return null;
  if (version === 3)
    return "This wallet has an incompatible transaction validation contract. Withdraw its funds and create a corrected agent wallet. Existing funds and withdrawal controls remain available.";
  return "This wallet uses shared gas. Withdraw its funds and create a self-funded agent. Existing funds and withdrawal controls remain available.";
}
