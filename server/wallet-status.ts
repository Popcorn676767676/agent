import {
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type PublicClient,
} from "viem";
import type { Agent } from "../shared/config";
import { canonical } from "../shared/canonical";
import { autoWalletMode } from "./auto-wallet";
import {
  hasAgentGasDeposit,
  walletExecutionProblem,
} from "../shared/wallet-version";
import {
  AGENT_ENTRY_POINT,
  entryPointAbi,
  selfFundedAbi,
} from "../shared/self-funded";

const abi = parseAbi([
  "function owner() view returns(address)",
  "function operator() view returns(address)",
  "function configHash() view returns(bytes32)",
  "function expiry() view returns(uint256)",
  "function paused() view returns(bool)",
  "function markets(address) view returns(bool allowed,uint256 minBuyTokensPerEth,uint256 minSellWeiPerToken,uint256 maxTokens)",
]);

// Display only confirmed, canonical state; a submitted transaction is not a completed step.
export async function readWalletStatus(
  client: PublicClient,
  agent: Agent,
  operator: Address,
  token?: Address,
  chainId = 4663,
) {
  if (!agent.wallet) return { wallet: null };
  if ((await client.getChainId()) !== chainId)
    throw new Error("Wrong RPC network");
  const head = await client.getBlockNumber({ cacheTime: 0 });
  if (head < 12n) throw new Error("Waiting for confirmed blocks");
  const blockNumber = head - 12n;
  const block = await client.getBlock({ blockNumber });
  const read = (
    functionName: "owner" | "operator" | "configHash" | "expiry" | "paused",
  ) =>
    client.readContract({
      address: agent.wallet as Address,
      abi,
      functionName,
      blockNumber,
    });
  const mode = await autoWalletMode(
    client,
    agent.wallet as Address,
    blockNumber,
  );
  const [owner, actualOperator, hash, expiry, paused, balance, market] =
    await Promise.all([
      read("owner"),
      read("operator"),
      read("configHash"),
      read("expiry"),
      read("paused"),
      client.getBalance({ address: agent.wallet as Address, blockNumber }),
      token && mode.version === 1
        ? client.readContract({
            address: agent.wallet as Address,
            abi,
            functionName: "markets",
            args: [token],
            blockNumber,
          })
        : null,
    ]);
  if (
    !block.hash ||
    (await client.getBlock({ blockNumber })).hash !== block.hash
  )
    throw new Error("Chain changed while checking setup. Refresh status.");
  const ownerMatches =
    String(owner).toLowerCase() === agent.owner.toLowerCase();
  const policyApproved =
    ownerMatches &&
    String(actualOperator).toLowerCase() === operator.toLowerCase() &&
    hash === keccak256(toHex(canonical(agent.config))) &&
    BigInt(expiry) > BigInt(Math.floor(Date.now() / 1000));
  const reserve =
    (BigInt(agent.config.budgetWei) * BigInt(agent.config.reserveBps)) / 10000n;
  let gasDeposit = 0n;
  if (hasAgentGasDeposit(mode.version)) {
    const entryPoint = await client.readContract({
      address: agent.wallet as Address,
      abi: selfFundedAbi,
      functionName: "entryPoint",
      blockNumber,
    });
    if (entryPoint.toLowerCase() !== AGENT_ENTRY_POINT.toLowerCase())
      throw new Error("Unexpected gas account");
    gasDeposit = await client.readContract({
      address: AGENT_ENTRY_POINT,
      abi: entryPointAbi,
      functionName: "balanceOf",
      args: [agent.wallet as Address],
      blockNumber,
    });
  }
  const tradingMinimum = BigInt(agent.config.orderWei) + reserve;
  const executionMinimum =
    tradingMinimum +
    (gasDeposit < BigInt(agent.config.maxGasWei)
      ? BigInt(agent.config.maxGasWei) - gasDeposit
      : 0n);
  // Initial setup funds the entire chosen budget, including its own gas
  // deposit. Resuming an existing agent must not demand its spent budget again.
  const budgetShortfall = BigInt(agent.config.budgetWei) > gasDeposit
    ? BigInt(agent.config.budgetWei) - gasDeposit
    : 0n;
  const requiredWalletBalance = agent.status === "draft"
    ? budgetShortfall
    : executionMinimum;
  if ((await client.getBlock({ blockNumber })).hash !== block.hash)
    throw new Error("Chain changed while checking setup. Refresh status.");
  return {
    wallet: agent.wallet,
    walletVersion: mode.version,
    automatic: mode.automatic,
    blockNumber: blockNumber.toString(),
    ownerMatches,
    policyApproved,
    expiry: Number(expiry),
    paused: Boolean(paused),
    balance: balance.toString(),
    minimumBalance: requiredWalletBalance.toString(),
    funded: balance >= requiredWalletBalance,
    selfFunded: hasAgentGasDeposit(mode.version),
    executionProblem: walletExecutionProblem(mode.version),
    gasDeposit: gasDeposit.toString(),
    withdrawableETH: (balance + gasDeposit).toString(),
    fundingShortfall: (balance < requiredWalletBalance
      ? requiredWalletBalance - balance
      : 0n
    ).toString(),
    token: token || null,
    market: market
      ? {
          allowed: market[0],
          minBuy: market[1].toString(),
          minSell: market[2].toString(),
          maxTokens: market[3].toString(),
        }
      : null,
  };
}
