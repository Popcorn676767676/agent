import { ELYSIUM_CHAIN_ID } from "../shared/network";
import type { WalletProvider } from "./wallet-network";

// Read-only confirmation polling. A timeout must never resubmit a transaction.
export async function waitForOwnerConfirmation(
  provider: WalletProvider,
  hash: string,
  pause = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
  attempts = 60,
) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash))
    throw new Error("Invalid transaction hash");
  for (let i = 0; i < attempts; i++) {
    if (Number(await provider.request({ method: "eth_chainId" })) !== ELYSIUM_CHAIN_ID)
      throw new Error(
        "Return to Elysium to check confirmation. Do not resend.",
      );
    const receipt = await provider.request({
      method: "eth_getTransactionReceipt",
      params: [hash],
    });
    if (receipt) {
      if (receipt.transactionHash?.toLowerCase() !== hash.toLowerCase())
        throw new Error("Wallet returned an inconsistent receipt");
      if (receipt.status === "0x0")
        throw new Error(
          "Transaction reverted. Inspect wallet activity before continuing.",
        );
      const head = BigInt(
        await provider.request({ method: "eth_blockNumber" }),
      );
      if (
        receipt.status === "0x1" &&
        head >= BigInt(receipt.blockNumber) + 12n
      ) {
        const block = await provider.request({
          method: "eth_getBlockByNumber",
          params: [receipt.blockNumber, false],
        });
        if (block?.hash === receipt.blockHash) return;
      }
    }
    await pause(2000);
  }
  throw new Error(
    "Confirmation is still pending. Use Check confirmation; do not send again.",
  );
}
