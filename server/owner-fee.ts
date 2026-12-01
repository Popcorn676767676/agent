import { toHex, type Address, type Hex, type PublicClient } from "viem";

// Orbit's eth_estimateGas includes the parent-chain data component.
// Pass both limits explicitly instead of letting wallets apply L1 fee defaults.
export async function estimateOwnerFee(
  client: PublicClient,
  call: { account: Address; to?: Address; data: Hex; value: bigint },
  chainId = 4663,
) {
  if ((await client.getChainId()) !== chainId)
    throw new Error("Wrong fee network");
  const price = await client.getGasPrice();
  if (price <= 0n) throw new Error("Network gas price is unavailable");
  // Blocks arrive every fraction of a second; use the same buffered cap while
  // estimating so a small base-fee change between RPC reads cannot reject it.
  const gasPrice = (price * 125n + 99n) / 100n;
  const estimate = await client.estimateGas({ ...call, gasPrice });
  if (estimate <= 0n) throw new Error("Network gas estimate is unavailable");
  const gas = (estimate * 120n + 99n) / 100n;
  return {
    gas: toHex(gas),
    gasPrice: toHex(gasPrice),
    estimatedCostWei: (estimate * price).toString(),
    maximumCostWei: (gas * gasPrice).toString(),
    expiresAt: Date.now() + 90000,
  };
}
