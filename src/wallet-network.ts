import { ELYSIUM_CHAIN_ID, ELYSIUM_CHAIN_HEX, ELYSIUM_CURRENCY, ELYSIUM_EXPLORER, ELYSIUM_RPC } from "../shared/network";

export type WalletProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<any>;
  on?: (event: string, cb: () => void) => void;
  removeListener?: (event: string, cb: () => void) => void;
};

export const ELYSIUM_NETWORK = {
  chainId: ELYSIUM_CHAIN_HEX,
  chainName: "Elysium",
  nativeCurrency: ELYSIUM_CURRENCY,
  rpcUrls: [ELYSIUM_RPC],
  blockExplorerUrls: [ELYSIUM_EXPLORER],
};

function errorCode(error: unknown) {
  const e = error as {
    code?: number;
    data?: { originalError?: { code?: number } };
  };
  return Number(e?.data?.originalError?.code ?? e?.code);
}

export async function ensureElysiumNetwork(provider: WalletProvider) {
  if (Number(await provider.request({ method: "eth_chainId" })) === ELYSIUM_CHAIN_ID)
    return;
  const switchNetwork = () =>
    provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: ELYSIUM_NETWORK.chainId }],
    });
  try {
    try {
      await switchNetwork();
    } catch (error) {
      if (errorCode(error) !== 4902) throw error;
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [ELYSIUM_NETWORK],
      });
      // Adding a network does not guarantee that the wallet selects it.
      if (Number(await provider.request({ method: "eth_chainId" })) !== ELYSIUM_CHAIN_ID)
        await switchNetwork();
    }
  } catch (error) {
    const code = errorCode(error);
    if (code === 4001)
      throw new Error(
        "Network change cancelled. Click Connect wallet to try again and approve Elysium in your wallet.",
      );
    if (code === -32002)
      throw new Error(
        "A wallet request is already pending. Open your wallet and complete or cancel it, then reconnect.",
      );
    throw new Error(
      "Your wallet could not switch networks. Select or add Elysium (99901) in your wallet, then reconnect.",
    );
  }
  if (Number(await provider.request({ method: "eth_chainId" })) !== ELYSIUM_CHAIN_ID)
    throw new Error(
      "Wrong network. The wallet has not selected Elysium (99901). Select it in your wallet, then reconnect.",
    );
}
