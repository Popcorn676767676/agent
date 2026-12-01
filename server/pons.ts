import { createReadBudget, sharedReadBudget } from "./rpc-budget";
import {
  mainnetDirectApprovalSchema,
  type MainnetDirectApproval,
} from "../shared/verification-policy";
import {
  createPublicClient,
  http,
  parseAbi,
  zeroAddress,
  keccak256,
  encodeFunctionData,
  decodeEventLog,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Phase } from "../shared/strategy";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { MONTRA_REGISTRY, MONTRA_POOL_MANAGER, montraDeployment, readMontraPool } from "./montra";
export const CHAIN_ID = 4663;
export const FACTORY = "0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e" as Address;
export const HOOK = "0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044" as Address;
export const factoryAbi = parseAbi([
  "struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint256 sweptAt; bool exists; }",
  "function getLaunchedToken(address) view returns (Launch)",
  "event TokenLaunched(address indexed token,address indexed curve,address indexed deployer,address pairToken,uint256 launchConfigId,uint256 graduationThreshold)",
]);
export const curveAbi = parseAbi([
  "function getReserves() view returns(uint256,uint256)",
  "function sellableTokens() view returns(uint256)",
  "function feeBps() view returns(uint256)",
  "function creatorTaxBps() view returns(uint256)",
  "function currentSnipeTaxBps(address) view returns(uint256)",
  "function realQuoteReserve() view returns(uint256)",
  "function readyToGraduate() view returns(bool)",
  "function buy(uint256,uint256,address) payable returns(uint256)",
  "function sell(uint256,uint256,address) returns(uint256)",
  "event CurveBuy(address indexed buyer,address indexed recipient,uint256 quoteIn,uint256 tokensOut,uint256 fee,uint256 tax)",
  "event CurveSell(address indexed seller,address indexed recipient,uint256 tokensIn,uint256 quoteOut,uint256 fee,uint256 tax)",
  "event CurveBuyRefunded(address indexed buyer,uint256 refund)",
]);
export const walletAbi = parseAbi([
  "function owner() view returns(address)",
  "function operator() view returns(address)",
  "function configHash() view returns(bytes32)",
  "function expiry() view returns(uint256)",
  "function paused() view returns(bool)",
  "function nonce() view returns(uint256)",
  "function trade(address,bool,uint256,uint256,uint256,uint256,bytes32) returns(uint256)",
  "function setPaused(bool)",
  "function revoke()",
  "function withdraw(address,uint256)",
  "function setPolicy(address,bytes32,uint256,uint256,uint256,uint256,uint256,uint256)",
  "function allowMarket(address,(bool,uint256,uint256,uint256))",
  "event Trade(address indexed token,bool buy,uint256 input,uint256 output,uint256 indexed tradeNonce)",
]);
export const tokenAbi = parseAbi([
  "function balanceOf(address) view returns(uint256)",
  "function decimals() view returns(uint8)",
  "event Transfer(address indexed from,address indexed to,uint256 value)",
]);
export const POOL_MANAGER =
  "0x8366a39CC670B4001A1121B8F6A443A643e40951" as Address;
export const swapAbi = parseAbi([
  "event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)",
]);
export const poolInfoAbi = parseAbi([
  "function launches(bytes32) view returns(bool registered,bool memecoinIsCurrency0,address memecoin,address quoteToken,address creator,address buybackCreatorRecipient,address protocolFeeRecipient,uint16 creatorTaxBps,uint16 protocolFeeShareBps,uint16 buybackBurnBps,uint16 hookFeeBps,uint16 maxInternalPriceImpactBps,bool buybackEnabled)",
]);
export interface CurveState {
  quoteReserve: bigint;
  tokenReserve: bigint;
  sellable: bigint;
  feeBps: bigint;
  creatorTaxBps: bigint;
  snipeBps: bigint;
  realReserve: bigint;
  ready: boolean;
}
const BPS = 10000n;
export function quoteBuy(s: CurveState, input: bigint) {
  if (
    input <= 0n ||
    s.quoteReserve <= 0n ||
    s.tokenReserve <= 0n ||
    s.sellable <= 0n ||
    s.ready
  )
    throw new Error("Curve does not accept this buy");
  if (
    s.feeBps < 0n ||
    s.creatorTaxBps < 0n ||
    s.feeBps + s.creatorTaxBps > 9900n
  )
    throw new Error("Invalid fees");
  const snipe =
    s.snipeBps > 9900n - s.feeBps - s.creatorTaxBps
      ? 9900n - s.feeBps - s.creatorTaxBps
      : s.snipeBps;
  const net =
    input -
    (input * s.feeBps) / BPS -
    (input * s.creatorTaxBps) / BPS -
    (input * snipe) / BPS;
  let output = (net * s.tokenReserve) / (s.quoteReserve + net),
    spent = input;
  if (output > s.sellable) {
    output = s.sellable;
    const required = (output * s.quoteReserve) / (s.tokenReserve - output) + 1n;
    const divisor = BPS - s.feeBps - s.creatorTaxBps - snipe;
    spent = (required * BPS + divisor - 1n) / divisor;
    if (spent > input) spent = input;
  }
  if (output <= 0n) throw new Error("Output rounds to zero");
  return {
    output,
    spent,
    refund: input - spent,
    fees:
      (spent * s.feeBps) / BPS +
      (spent * s.creatorTaxBps) / BPS +
      (spent * snipe) / BPS,
  };
}
export function quoteSell(s: CurveState, input: bigint) {
  if (s.ready || input <= 0n || s.tokenReserve <= 0n)
    throw new Error("Curve sell is unavailable");
  const gross = (input * s.quoteReserve) / (s.tokenReserve + input);
  const fees = (gross * s.feeBps) / BPS + (gross * s.creatorTaxBps) / BPS;
  const output = gross - fees;
  if (output <= 0n || gross > s.realReserve)
    throw new Error("Insufficient real reserves");
  return { output, spent: input, refund: 0n, fees };
}
// On partial fills the PONS bound is spent*minimum <= requestedInput*actualOutput.
export function rateMinimum(
  output: bigint,
  requested: bigint,
  spent: bigint,
  slippageBps: number,
) {
  if (spent <= 0n || slippageBps < 0 || slippageBps >= 10000)
    throw new Error("Invalid rate");
  return (output * requested * BigInt(10000 - slippageBps)) / (spent * 10000n);
}
export interface VerifiedManifest {
  chainId: number;
  contracts: Record<string, { address: Address; codeHash: Hex }>;
  walletFactory: Address;
  v4Executor: Address;
  operator: Address;
  reviewed: boolean;
  forkTestsPassed: boolean;
  testnetTestsPassed: boolean;
  mainnetDirectApproval?: MainnetDirectApproval;
  sourceReviewId: string;
  selfFundedWalletReviewId?: string;
}
const manifestAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((v) => v !== zeroAddress);
const manifestSchema = z
  .object({
    chainId: z.union([z.literal(CHAIN_ID), z.literal(ELYSIUM_CHAIN_ID)]),
    contracts: z.record(
      z.string(),
      z
        .object({
          address: manifestAddress,
          codeHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
        })
        .strict(),
    ),
    walletFactory: manifestAddress,
    v4Executor: manifestAddress,
    operator: manifestAddress,
    reviewed: z.boolean(),
    forkTestsPassed: z.boolean(),
    testnetTestsPassed: z.boolean(),
    mainnetDirectApproval: mainnetDirectApprovalSchema.optional(),
    sourceReviewId: z.string().max(500),
    selfFundedWalletReviewId: z.string().min(1).max(500).optional(),
  })
  .strict();
export function parseManifest(value: unknown): VerifiedManifest {
  const m = manifestSchema.parse(value);
  if (m.chainId === ELYSIUM_CHAIN_ID) {
    for (const name of ["montraFactory", "montraLens", "montraRouter", "hook"])
      if (!m.contracts[name]) throw new Error(`Missing Montra contract: ${name}`);
    for (const [name, address] of Object.entries({
      montraRegistry: MONTRA_REGISTRY,
      poolManager: MONTRA_POOL_MANAGER,
      factory: m.v4Executor,
      v4Executor: m.v4Executor,
      quoter: m.v4Executor,
      walletFactory: m.walletFactory,
    })) {
      if (m.contracts[name]?.address.toLowerCase() !== address.toLowerCase())
        throw new Error(`Manifest address mismatch: ${name}`);
    }
    return m as VerifiedManifest;
  }
  for (const [name, address] of Object.entries({
    factory: FACTORY,
    hook: HOOK,
    poolManager: POOL_MANAGER,
    walletFactory: m.walletFactory,
    v4Executor: m.v4Executor,
  })) {
    if (m.contracts[name]?.address.toLowerCase() !== address.toLowerCase())
      throw new Error(`Manifest address mismatch: ${name}`);
  }
  if (!m.contracts.quoter) throw new Error("Missing quoter identity");
  return m as VerifiedManifest;
}
export async function loadManifest(): Promise<VerifiedManifest | null> {
  if (
    !process.env.VERIFIED_MANIFEST_PATH &&
    !process.env.VERIFIED_MANIFEST_JSON
  )
    return null;
  try {
    if (
      process.env.VERIFIED_MANIFEST_PATH &&
      process.env.VERIFIED_MANIFEST_JSON
    )
      return null;
    return parseManifest(
      JSON.parse(
        process.env.VERIFIED_MANIFEST_JSON ||
          (await readFile(process.env.VERIFIED_MANIFEST_PATH!, "utf8")),
      ),
    );
  } catch {
    return null;
  }
}
export class PonsAdapter {
  private marketManifest?: VerifiedManifest;
  constructor(public client: PublicClient) {}
  async verify(manifest: VerifiedManifest) {
    if ((await this.client.getChainId()) !== manifest.chainId)
      throw new Error("Wrong network");
    for (const c of Object.values(manifest.contracts)) {
      const code = await this.client.getCode({ address: c.address });
      if (!code || keccak256(code) !== c.codeHash)
        throw new Error(`Contract identity changed: ${c.address}`);
    }
    if (manifest.chainId === ELYSIUM_CHAIN_ID) {
      const venue = await montraDeployment(this.client, await this.client.getBlockNumber());
      if (venue.factory.toLowerCase() !== manifest.contracts.montraFactory.address.toLowerCase() ||
          venue.lens.toLowerCase() !== manifest.contracts.montraLens.address.toLowerCase() ||
          venue.router.toLowerCase() !== manifest.contracts.montraRouter.address.toLowerCase())
        throw new Error("Montra registry no longer matches the reviewed deployment");
      const abi = parseAbi([
        "function lens() view returns (address)",
        "function router() view returns (address)",
        "function hook() view returns (address)",
      ]);
      for (const [name, contract] of [
        ["lens", "montraLens"], ["router", "montraRouter"], ["hook", "hook"],
      ] as const) {
        const actual = await this.client.readContract({
          address: manifest.v4Executor, abi, functionName: name,
        });
        if (actual.toLowerCase() !== manifest.contracts[contract].address.toLowerCase())
          throw new Error(`Montra execution identity changed: ${name}`);
      }
    }
    this.marketManifest = manifest;
  }
  async state(token: Address, recipient: Address, blockNumber?: bigint, manifest = this.marketManifest) {
    const elysium = manifest?.chainId === ELYSIUM_CHAIN_ID;
    const l = await this.client.readContract({
      address: elysium ? manifest.contracts.factory.address : FACTORY,
      abi: factoryAbi,
      functionName: "getLaunchedToken",
      args: [token],
      blockNumber,
    });
    if (!l.exists || l.token.toLowerCase() !== token.toLowerCase())
      throw new Error("Unsupported factory or legacy token");
    if (l.pairToken !== zeroAddress)
      throw new Error("Custom quote assets are unsupported");
    if (elysium) {
      const montra = await readMontraPool(this.client, token, blockNumber ?? await this.client.getBlockNumber());
      if (montra.key.hooks.toLowerCase() !== manifest.contracts.hook.address.toLowerCase() ||
          montra.router.toLowerCase() !== manifest.contracts.montraRouter.address.toLowerCase())
        throw new Error("Montra market uses an unapproved execution route");
      return { launch: l, phase: "pool" as const, curve: undefined, montra };
    }
    const phase = (["curve", "transition", "pool", "recovery"] as Phase[])[
      l.phase
    ];
    if (!phase) throw new Error("Unknown protocol phase");
    let curve: CurveState | undefined;
    if (phase === "curve") {
      const contracts = [
        { address: l.curve, abi: curveAbi, functionName: "getReserves" },
        { address: l.curve, abi: curveAbi, functionName: "sellableTokens" },
        { address: l.curve, abi: curveAbi, functionName: "feeBps" },
        { address: l.curve, abi: curveAbi, functionName: "creatorTaxBps" },
        {
          address: l.curve,
          abi: curveAbi,
          functionName: "currentSnipeTaxBps",
          args: [recipient],
        },
        { address: l.curve, abi: curveAbi, functionName: "realQuoteReserve" },
        { address: l.curve, abi: curveAbi, functionName: "readyToGraduate" },
      ] as const;
      const [
        reserves,
        sellable,
        feeBps,
        creatorTaxBps,
        snipeBps,
        realReserve,
        ready,
      ] = this.client.batch?.multicall
        ? ((await Promise.all(
            contracts.map((call) =>
              this.client.readContract({ ...call, blockNumber }),
            ),
          )) as [
            readonly [bigint, bigint],
            bigint,
            bigint,
            bigint,
            bigint,
            bigint,
            boolean,
          ])
        : await this.client.multicall({
            // Execute viem's local aggregate bytecode in eth_call, without trusting
            // a deployed aggregator or changing the sender of wallet simulations.
            deployless: true,
            allowFailure: false,
            blockNumber,
            contracts,
          });
      curve = {
        quoteReserve: reserves[0],
        tokenReserve: reserves[1],
        sellable,
        feeBps,
        creatorTaxBps,
        snipeBps,
        realReserve,
        ready,
      };
    }
    return { launch: l, phase, curve };
  }
  async simulateWallet(
    wallet: Address,
    operator: Address,
    token: Address,
    buy: boolean,
    amount: bigint,
    minimum: bigint,
    deadline: bigint,
    nonce: bigint,
    configHash: Hex,
  ) {
    return this.client.simulateContract({
      address: wallet,
      abi: walletAbi,
      functionName: "trade",
      args: [token, buy, amount, minimum, deadline, nonce, configHash],
      account: operator,
    });
  }
  buildWalletCall(
    wallet: Address,
    token: Address,
    buy: boolean,
    amount: bigint,
    minimum: bigint,
    deadline: bigint,
    nonce: bigint,
    configHash: Hex,
  ) {
    return {
      to: wallet,
      data: encodeFunctionData({
        abi: walletAbi,
        functionName: "trade",
        args: [token, buy, amount, minimum, deadline, nonce, configHash],
      }),
      value: 0n,
    };
  }
  reconcileCurve(logs: readonly any[], curve: Address, wallet: Address) {
    let fill: any;
    let refund = 0n;
    for (const log of logs) {
      if (log.address.toLowerCase() !== curve.toLowerCase()) continue;
      try {
        const e = decodeEventLog({
          abi: curveAbi,
          data: log.data,
          topics: log.topics,
        });
        if (
          e.eventName === "CurveBuyRefunded" &&
          e.args.buyer.toLowerCase() === wallet.toLowerCase()
        )
          refund += e.args.refund;
        else if (
          (e.eventName === "CurveBuy" || e.eventName === "CurveSell") &&
          e.args.recipient.toLowerCase() === wallet.toLowerCase()
        )
          fill = {
            side: e.eventName === "CurveBuy" ? "buy" : "sell",
            ...e.args,
          };
      } catch {}
    }
    if (!fill) throw new Error("No attributable curve fill in receipt");
    return { ...fill, refund };
  }
}
export function rpcClient(url = process.env.PONS_RPC_URL, budget?: ReturnType<typeof createReadBudget>) {
  if (!url)
    throw new Error("PONS_RPC_URL is not configured");
  return createPublicClient({
    transport: (options) => {
      const base = http(url, {
        timeout: 15000,
        retryCount: 0,
      })(options);
      return {
        ...base,
        request: (budget ? budget(base.request) : sharedReadBudget(url, base.request)) as typeof base.request,
      };
    },
  });
}
