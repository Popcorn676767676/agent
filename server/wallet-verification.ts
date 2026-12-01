import { keccak256, parseAbi, type Address, type PublicClient } from "viem";
import type { VerifiedManifest } from "./pons";
export async function verifyWallet(
  client: PublicClient,
  wallet: Address,
  owner: Address,
  manifest: VerifiedManifest,
) {
  const factoryCode = await client.getCode({ address: manifest.walletFactory });
  if (
    !factoryCode ||
    keccak256(factoryCode) !== manifest.contracts.walletFactory?.codeHash
  )
    throw new Error(
      "Wallet factory identity does not match reviewed deployment",
    );
  const abi = parseAbi([
    "function owner() view returns(address)",
    "function factory() view returns(address)",
    "function v4() view returns(address)",
    "function chain() view returns(uint256)",
  ]);
  const [who, factory, v4, chain] = await Promise.all(
    ["owner", "factory", "v4", "chain"].map((functionName) =>
      client.readContract({ address: wallet, abi, functionName } as any),
    ),
  );
  if (
    String(who).toLowerCase() !== owner.toLowerCase() ||
    String(factory).toLowerCase() !== manifest.contracts.factory.address.toLowerCase() ||
    String(v4).toLowerCase() !== manifest.v4Executor.toLowerCase() ||
    BigInt(chain as any) !== BigInt(manifest.chainId)
  )
    throw new Error("Wallet immutable ownership or routing does not match");
  // Caller verifies the canonical WalletCreated event from the code-pinned factory.
  // One runtime codehash cannot apply across owners because constructor immutables differ.
}
