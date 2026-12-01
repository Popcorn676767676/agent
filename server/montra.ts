import {
  createPublicClient,
  encodeAbiParameters,
  http,
  isAddressEqual,
  keccak256,
  parseAbi,
  stringToHex,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem";
import {
  ELYSIUM_CHAIN_ID,
  ELYSIUM_RPC,
  MONTRA_REGISTRY,
  MONTRA_POOL_MANAGER,
} from "../shared/network";

export { MONTRA_REGISTRY, MONTRA_POOL_MANAGER };
const registryAbi = parseAbi([
  "function get(bytes32 key) view returns (address)",
  "function isKnownHook(address hook) view returns (bool)",
]);
const keyStruct =
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";
const lensAbi = parseAbi([
  keyStruct,
  "struct PoolConfig { uint24 totalFeePips; uint24 lpFeePips; uint24 protocolFeePips; bool exists; bool quoteIsCurrency0; bool liquiditySealed; bool seeded; bool feeLocked; uint40 earlyBuyFeeUntil; int24 graduationTick; int24 lpLineTick; uint8 stage; uint32 lpCrossedAt; uint16 lpHeldSeconds; uint24 totalFeeMinPips; uint24 totalFeeMaxPips; address liquidityPolicy; int24 seedTickLower; int24 seedTickUpper; uint24 earlyBuyFeeStartPips; uint32 earlyBuyFeeWindow; uint128 seedLiquidity; address recipient; }",
  "struct PoolView { PoolKey key; PoolConfig config; uint160 sqrtPriceX96; int24 tick; uint24 poolLpFee; uint128 activeLiquidity; uint24 totalFee; uint24 lpFee; uint24 protocolFee; uint24 creatorFee; uint256 effectiveTotalFee; uint24 buyFee; uint256 buyEffectiveTotalFee; uint24 coreProtocolFeeZeroForOne; uint24 coreProtocolFeeOneForZero; uint256 pendingCreator; uint256 tab; uint256 harvestableQuote; uint256 harvestableToken; uint256 pendingProtocol; uint256 graduationProgressBps; uint256 lpLineProgressBps; uint256 lpLineHeldSeconds; uint256 lpLineHoldSeconds; }",
  "function tokenView(address token) view returns (PoolView)",
]);
const routerAbi = parseAbi([
  keyStruct,
  "function quoteExactIn(PoolKey key, bool zeroForOne, uint128 amountIn) returns (uint256)",
]);
export const montraLaunchAbi = parseAbi([
  "event TokenLaunched(address indexed token, address indexed creator, bytes32 indexed poolId, uint256 configId, address quote, bool quoteIsCurrency0, uint256 supply, int24 startTick, address feeRecipient, bool feeLocked, uint256 firstBuyIn, uint256 firstBuyOut)",
]);

export function montraClient() {
  return createPublicClient({
    transport: http(process.env.ELYSIUM_READ_RPC_URL || ELYSIUM_RPC, {
      timeout: 12_000,
      retryCount: 0,
    }),
  });
}

export async function montraDeployment(
  client: PublicClient,
  blockNumber: bigint,
) {
  if ((await client.getChainId()) !== ELYSIUM_CHAIN_ID)
    throw new Error("Market RPC is not on Elysium");
  const get = (name: string) =>
    client.readContract({
      address: MONTRA_REGISTRY,
      abi: registryAbi,
      functionName: "get",
      args: [stringToHex(name, { size: 32 })],
      blockNumber,
    });
  const [factory, lens, router, manager] = await Promise.all([
    get("factory"),
    get("lens"),
    get("router"),
    get("poolManager"),
  ]);
  if (
    [factory, lens, router].some((address) => address === zeroAddress) ||
    !isAddressEqual(manager, MONTRA_POOL_MANAGER)
  )
    throw new Error("Unsupported Montra deployment");
  return { factory, lens, router };
}

export async function montraLaunches(
  client: PublicClient,
  factory: Address,
  fromBlock: bigint,
  toBlock: bigint,
) {
  const logs = await client.getContractEvents({
    abi: montraLaunchAbi,
    address: factory,
    eventName: "TokenLaunched",
    strict: true,
    fromBlock,
    toBlock,
  });
  return logs.filter(
    ({ args }) => args.quote === zeroAddress && args.quoteIsCurrency0,
  );
}

export async function readMontraPool(
  client: PublicClient,
  token: Address,
  blockNumber: bigint,
) {
  if (token === zeroAddress) throw new Error("A launch token is required");
  const { lens, router } = await montraDeployment(client, blockNumber);
  const view = await client.readContract({
    address: lens,
    abi: lensAbi,
    functionName: "tokenView",
    args: [token],
    blockNumber,
  });
  const { key, config } = view;
  if (
    !config.exists ||
    !config.seeded ||
    !config.quoteIsCurrency0 ||
    key.currency0 !== zeroAddress ||
    !isAddressEqual(key.currency1, token) ||
    view.sqrtPriceX96 === 0n
  )
    throw new Error(
      "Unsupported Montra market. A seeded native HYPE pool is required",
    );
  const knownHook = await client.readContract({
    address: MONTRA_REGISTRY,
    abi: registryAbi,
    functionName: "isKnownHook",
    args: [key.hooks],
    blockNumber,
  });
  if (!knownHook) throw new Error("Unrecognized Montra hook");

  const poolId = keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint24" },
        { type: "int24" },
        { type: "address" },
      ],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );
  return {
    poolId,
    key,
    router,
    blockNumber,
    sqrtPriceX96: view.sqrtPriceX96,
    activeLiquidity: view.activeLiquidity,
    buyFeePips: view.buyEffectiveTotalFee,
    sellFeePips: view.effectiveTotalFee,
    graduationProgressBps: view.graduationProgressBps,
    graduated: config.stage >= 2,
  };
}

export async function quoteMontra(
  client: PublicClient,
  pool: Awaited<ReturnType<typeof readMontraPool>>,
  buy: boolean,
  amount: bigint,
) {
  if (amount <= 0n || amount >= 2n ** 128n)
    throw new Error("Invalid Montra quote amount");
  const { result } = await client.simulateContract({
    address: pool.router,
    abi: routerAbi,
    functionName: "quoteExactIn",
    args: [pool.key, buy, amount],
    blockNumber: pool.blockNumber,
  });
  if (result <= 0n) throw new Error("Montra quote has no output");
  return result;
}
