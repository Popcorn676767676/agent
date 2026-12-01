export const ELYSIUM_CHAIN_ID = 99901;
export const ELYSIUM_CHAIN_HEX = "0x1863d";
export const ELYSIUM_RPC = "https://rpc.elysium.kinetiq.xyz";
export const ELYSIUM_EXPLORER = "https://elysium.kinetiq.xyz/explorer";
export const ELYSIUM_CURRENCY = { name: "HYPE", symbol: "HYPE", decimals: 18 };
export const MONTRA_REGISTRY = "0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7";
export const MONTRA_POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1";

export function walletSessionKey(token: string) {
  return `runloom:${ELYSIUM_CHAIN_ID}:${token}`;
}
