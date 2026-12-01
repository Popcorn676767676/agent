import { transientServiceError } from "./service-recovery";
import {
  encodeDeployData,
  encodeFunctionData,
  decodeAbiParameters,
  keccak256,
  toHex,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import artifact from "../config/auto-wallet.json";
import selfFundedArtifact from "../config/self-funded-wallet.json";
import legacySelfFundedArtifact from "../config/self-funded-wallet-v3.json";
import {
  CURRENT_WALLET_VERSION,
  hasAgentGasDeposit,
} from "../shared/wallet-version";
import { AGENT_ENTRY_POINT } from "../shared/self-funded";
import { walletPolicyProblem } from "../shared/setup-settings";
import { canonical } from "../shared/canonical";
import type { Agent } from "../shared/config";
import { FACTORY, type VerifiedManifest } from "./pons";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
export const autoAbi = artifact.abi;
export const SELF_FUNDED_REVIEW_ID = `docs/self-funded-v4-review.md#sha256-${selfFundedArtifact.sourceSha256}`;
const walletArtifact = (version: number) => {
  if (version === 4) return selfFundedArtifact;
  if (version === 3) return legacySelfFundedArtifact;
  if (version === 2) return artifact;
  throw new Error("Unsupported wallet version");
};
const featureAbi = parseAbi([
  "function walletVersion() view returns(uint256)",
  "function autoDiscoveryEnabled() view returns(bool)",
]);
export async function autoWalletMode(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
) {
  // Missing getter on legacy wallets never grants discovery permission.
  let version: unknown;
  try {
    version = await client.readContract({
      address: wallet,
      abi: featureAbi,
      functionName: "walletVersion",
      blockNumber,
    });
  } catch (error) {
    // A transport outage is not evidence of a legacy wallet. Preserve recovery.
    if (transientServiceError(error)) throw error;
    return { version: 1, automatic: false };
  }
  if (version !== 2n && version !== 3n && version !== 4n)
    return { version: 1, automatic: false };
  return {
    version: Number(version),
    automatic: await client.readContract({
      address: wallet,
      abi: featureAbi,
      functionName: "autoDiscoveryEnabled",
      blockNumber,
    }),
  };
}
export function autoPolicy(
  a: Agent,
  m: VerifiedManifest,
  expiry: number,
  version = 2,
) {
  const problem = walletPolicyProblem(a.config);
  if (problem) throw new Error(problem);
  return {
    operator: m.operator,
    configHash: keccak256(toHex(canonical(a.config))),
    expiry: BigInt(expiry),
    perTrade: BigInt(a.config.orderWei),
    dailyLimit: BigInt(a.config.maxDailySpendWei),
    totalLimit: BigInt(a.config.budgetWei),
    reserveFloor:
      (BigInt(a.config.budgetWei) * BigInt(a.config.reserveBps)) / 10000n,
    maxDailyTrades: BigInt(a.config.maxDailyTrades),
    maxSlippageBps: BigInt(a.config.maxSlippageBps),
    maxPositions: BigInt(a.config.maxPositions),
    ...(hasAgentGasDeposit(version)
      ? { maxGasWei: BigInt(a.config.maxGasWei) }
      : {}),
  };
}
export function autoDeployment(
  a: Agent,
  m: VerifiedManifest,
  expiry: number,
  version = CURRENT_WALLET_VERSION,
): Hex {
  if (version === CURRENT_WALLET_VERSION) requireSelfFundedReview(m);
  const selected = walletArtifact(version);
  return encodeDeployData({
    abi: selected.abi,
    bytecode: selected.bytecode as Hex,
    args: [
      a.owner,
      m.chainId === ELYSIUM_CHAIN_ID ? m.contracts.factory.address : FACTORY,
      m.v4Executor,
      m.contracts.quoter.address,
      m.chainId === ELYSIUM_CHAIN_ID ? BigInt(ELYSIUM_CHAIN_ID) : 4663n,
      keccak256(toHex(a.id)),
      autoPolicy(a, m, expiry, version),
      ...(hasAgentGasDeposit(version) ? [AGENT_ENTRY_POINT] : []),
    ],
  });
}
export function requireSelfFundedReview(m: VerifiedManifest) {
  if (
    m.selfFundedWalletReviewId !== SELF_FUNDED_REVIEW_ID ||
    m.contracts.entryPoint?.address.toLowerCase() !==
      AGENT_ENTRY_POINT.toLowerCase()
  )
    throw new Error(
      "Self-funded wallet review and verified EntryPoint are required before creating or starting an agent",
    );
}
export function autoPolicyData(
  a: Agent,
  m: VerifiedManifest,
  expiry: number,
  version = 2,
) {
  if (version === CURRENT_WALLET_VERSION) requireSelfFundedReview(m);
  return encodeFunctionData({
    abi: walletArtifact(version).abi,
    functionName: "setAutoPolicy",
    args: [autoPolicy(a, m, expiry, version)],
  });
}
export async function verifyAutoCreation(
  client: PublicClient,
  a: Agent,
  m: VerifiedManifest,
  hash: Hex,
  receipt: any,
): Promise<Address> {
  if (
    !receipt.contractAddress ||
    receipt.to !== null ||
    receipt.status !== "success"
  )
    throw new Error("Not an automatic-wallet creation");
  const tx = await client.getTransaction({ hash });
  const version = tx.input.startsWith(selfFundedArtifact.bytecode)
    ? 4
    : tx.input.startsWith(legacySelfFundedArtifact.bytecode)
      ? 3
      : 2;
  const selected = walletArtifact(version);
  if (
    tx.to !== null ||
    tx.from.toLowerCase() !== a.owner.toLowerCase() ||
    tx.value !== 0n ||
    !tx.input.startsWith(selected.bytecode)
  )
    throw new Error("Unexpected wallet deployment transaction");
  const constructor = selected.abi.find((item) => item.type === "constructor")!;
  const args = decodeAbiParameters(
    constructor.inputs as any,
    `0x${tx.input.slice(selected.bytecode.length)}`,
  ) as any;
  const expiry = Number(args[6].expiry);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (
    block.hash !== receipt.blockHash ||
    expiry <= Number(block.timestamp) ||
    expiry > Number(block.timestamp) + 7 * 86400 + 300 ||
    tx.input !== autoDeployment(a, m, expiry, version)
  )
    throw new Error(
      "Deployment settings, agent identity or canonical receipt do not match",
    );
  // Recreate the exact immutable-bearing runtime with a read-only constructor call.
  const simulated = await client.call({
    account: a.owner as Address,
    data: tx.input,
    blockNumber: receipt.blockNumber,
  });
  const code = await client.getCode({
    address: receipt.contractAddress,
    blockNumber: receipt.blockNumber,
  });
  if (!simulated.data || !code || keccak256(simulated.data) !== keccak256(code))
    throw new Error("Automatic wallet runtime mismatch");
  return receipt.contractAddress;
}
