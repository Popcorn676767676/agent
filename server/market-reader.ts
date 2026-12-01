import { holderRetention } from "./indexer";
import { completeTransferHistory } from "./live-markets";
import {
  parseAbi,
  keccak256,
  encodeAbiParameters,
  toHex,
  type Address,
  type PublicClient,
} from "viem";
import { type DB, json } from "./db";
import {
  PonsAdapter,
  HOOK,
  loadManifest,
  curveAbi,
  swapAbi,
  poolInfoAbi,
  type VerifiedManifest,
} from "./pons";


import type { Market } from "../shared/strategy";
import type { StrategyConfig } from "../shared/config";
import { StaleMarketCheckpoint } from "./market-failure";
export async function v4Quote(
  client: PublicClient,
  token: Address,
  buy: boolean,
  amount: bigint,
) {
  const m = await loadManifest();
  if (!m?.contracts.quoter)
    throw new Error("Verified v4 quoter is not deployed");
  const result = await client.simulateContract({
    address: m.contracts.quoter.address,
    abi: parseAbi([
      "function quote(address,bool,uint256) returns(uint256,uint256)",
    ]),
    functionName: "quote",
    args: [token, buy, amount],
  });
  return {
    spent: result.result[0],
    output: result.result[1],
    refund: amount - result.result[0],
  };
}
export async function readMarket(
  db: DB,
  adapter: PonsAdapter,
  row: any,
  recipient: Address,
  c: StrategyConfig,
  options: { record?: boolean; verifiedManifest?: VerifiedManifest } = {},
): Promise<Market> {
  const checkpoint = (
    await db.query(
      "SELECT c.block_number,b.hash,b.timestamp FROM checkpoints c LEFT JOIN chain_blocks b ON b.number=c.block_number WHERE c.name='pons'",
    )
  ).rows[0];
  if (!checkpoint) throw new Error("Confirmed index checkpoint is unavailable");
  // The indexer persisted this canonical header atomically with the checkpoint.
  // Revalidate its hash after reading state, before recording any observation.
  const block =
    checkpoint.hash && checkpoint.timestamp != null
      ? {
          number: BigInt(checkpoint.block_number),
          hash: checkpoint.hash,
          timestamp: BigInt(checkpoint.timestamp),
        }
      : await adapter.client.getBlock({
          blockNumber: BigInt(checkpoint.block_number),
        });
  const now = Number(block.timestamp);
  if (now > Date.now() / 1000 || Date.now() / 1000 - now > c.staleAfterSec)
    throw new StaleMarketCheckpoint(Date.now() / 1000 - now, c.staleAfterSec);
  const manifest = options.verifiedManifest || (await loadManifest());
  if (!manifest) throw new Error("Verified manifest unavailable");
  if (!options.verifiedManifest) await adapter.verify(manifest);
  const s = await adapter.state(row.token, recipient, block.number, manifest);
  const poolId = s.montra?.poolId ?? keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint24" },
        { type: "int24" },
        { type: "address" },
      ],
      [
        "0x0000000000000000000000000000000000000000",
        row.token,
        s.launch.poolFee,
        s.launch.tickSpacing,
        HOOK,
      ],
    ),
  );
  let price = 0n,
    liquidity = 0n,
    feeBps = 0,
    snipeBps = 0,
    progressBps = 10000;
  if (s.montra) {
    const { sqrtPriceX96, activeLiquidity, buyFeePips, sellFeePips, graduationProgressBps } = s.montra;
    price = ((1n << 192n) * 10n ** 18n) / (sqrtPriceX96 * sqrtPriceX96);
    liquidity = (activeLiquidity * (1n << 96n)) / sqrtPriceX96;
    feeBps = Number((sellFeePips + 99n) / 100n);
    snipeBps = Math.max(0, Number((buyFeePips + 99n) / 100n) - feeBps);
    progressBps = Number(graduationProgressBps);
  } else if (s.curve) {
    price = (s.curve.quoteReserve * 10n ** 18n) / s.curve.tokenReserve;
    liquidity = s.curve.realReserve;
    feeBps = Number(s.curve.feeBps + s.curve.creatorTaxBps);
    snipeBps = Number(s.curve.snipeBps);
    progressBps = Number((liquidity * 10000n) / s.launch.graduationThreshold);
  } else if (s.phase === "pool") {
    const manager = manifest.contracts.poolManager.address;
    const id = keccak256(
      encodeAbiParameters(
        [
          { type: "address" },
          { type: "address" },
          { type: "uint24" },
          { type: "int24" },
          { type: "address" },
        ],
        [
          "0x0000000000000000000000000000000000000000",
          row.token,
          s.launch.poolFee,
          s.launch.tickSpacing,
          HOOK,
        ],
      ),
    );
    const slot = keccak256(
      encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [id, 6n]),
    );
    const abi = parseAbi(["function extsload(bytes32) view returns(bytes32)"]);
    const [packed, packedLiquidity] = await Promise.all([
      adapter.client.readContract({
        address: manager,
        abi,
        functionName: "extsload",
        args: [slot],
        blockNumber: block.number,
      }),
      adapter.client.readContract({
        address: manager,
        abi,
        functionName: "extsload",
        args: [toHex(BigInt(slot) + 3n, { size: 32 })],
        blockNumber: block.number,
      }),
    ]);
    const sqrt = BigInt(packed) & ((1n << 160n) - 1n);
    if (!sqrt) throw new Error("Pool is not initialized");
    price = ((1n << 192n) * 10n ** 18n) / (sqrt * sqrt);
    liquidity =
      ((BigInt(packedLiquidity) & ((1n << 128n) - 1n)) * (1n << 96n)) / sqrt;
    const info = await adapter.client.readContract({
      address: HOOK,
      abi: poolInfoAbi,
      functionName: "launches",
      args: [poolId],
      blockNumber: block.number,
    });
    if (!info[0] || info[2].toLowerCase() !== row.token.toLowerCase())
      throw new Error("Pool hook registration is inconsistent");
    feeBps = Number(info[10]) + Number(info[7]);
  }
  if (
    (await adapter.client.getBlock({ blockNumber: block.number })).hash !==
    block.hash
  )
    throw new Error("Market observation reorganized while reading state");
  if (options.record !== false && price > 0n) {
    // Collector and execution reads share an idempotent observation. Commit against the
    // indexed canonical block and previous sample in one conditional INSERT.
    // No long global D1 transaction competes with the indexer or signer.
    const previous = (
      await db.query(
        "SELECT block_number FROM market_samples WHERE token=$1 ORDER BY block_number DESC LIMIT 1",
        [row.token],
      )
    ).rows[0];
    if (!previous || BigInt(previous.block_number) < block.number) {
      const events = (
        await db.query(
          "SELECT e.address,e.data,e.topics FROM chain_events e JOIN chain_blocks b ON b.number=e.block_number WHERE (lower(e.address)=lower($1) OR lower(e.address)=lower($4)) AND e.block_number > $2 AND e.block_number <= $3 AND b.timestamp >= $5",
          [
            row.curve,
            previous?.block_number || block.number.toString(),
            block.number.toString(),
            manifest.contracts.poolManager.address,
            now - c.lookbackSec,
          ],
        )
      ).rows;
      let volume = 0n,
        trades = 0;
      const { decodeEventLog } = await import("viem");
      for (const e of events)
        try {
          if (
            e.address.toLowerCase() ===
            manifest.contracts.poolManager.address.toLowerCase()
          ) {
            const d = decodeEventLog({
              abi: swapAbi,
              data: e.data,
              topics: e.topics,
            });
            if (d.args.id === poolId) {
              volume += d.args.amount0 < 0n ? -d.args.amount0 : d.args.amount0;
              trades++;
            }
          } else {
            const d = decodeEventLog({
              abi: curveAbi,
              data: e.data,
              topics: e.topics,
            });
            if (d.eventName === "CurveBuy") {
              volume += d.args.quoteIn;
              trades++;
            }
            if (d.eventName === "CurveSell") {
              volume += d.args.quoteOut;
              trades++;
            }
          }
        } catch {}
      await db.query(
        "INSERT INTO market_samples(token,block_number,at,price,volume,trades) SELECT $1,$2,$3,$4,$5,$6 WHERE EXISTS(SELECT 1 FROM chain_blocks WHERE number=$2 AND hash=$7) AND COALESCE((SELECT max(block_number) FROM market_samples WHERE token=$1),-1)=CAST($8 AS BIGINT) ON CONFLICT DO NOTHING",
        [
          row.token,
          block.number.toString(),
          now,
          price.toString(),
          volume.toString(),
          trades,
          block.hash,
          previous?.block_number ?? -1,
        ],
      );
    }
  }
  const samples = (
    await db.query(
      "SELECT at,price,volume,trades FROM market_samples WHERE token=$1 AND at >= $2 AND block_number <= $3 ORDER BY at",
      [row.token, now - c.lookbackSec, block.number.toString()],
    )
  ).rows.map((r) => ({
    time: Number(r.at),
    price: BigInt(r.price),
    volume: BigInt(r.volume),
    trades: r.trades,
  }));
  const cp = c.plan === "Dip Hunter" ? (
    await db.query(
      "SELECT b.timestamp FROM checkpoints c JOIN chain_blocks b ON b.number=c.block_number WHERE c.name='pons'",
    )
  ).rows[0] : null;
  const retention =
    cp &&
    now - Number(cp.timestamp) <= c.staleAfterSec &&
    (await completeTransferHistory(db, Number(row.launched_at)))
      ? await holderRetention(
          db,
          row.token,
          now - c.lookbackSec,
          Number(cp.timestamp),
          [row.curve, manifest.contracts.poolManager.address, manifest.contracts.hook.address],
        )
      : undefined;
  const old = row.snapshot;
  const lastProgressAt = !old
    ? 0
    : old.progressBps !== progressBps
      ? now
      : old.lastProgressAt;
  const graduated = s.montra ? s.montra.graduated : s.phase === "pool";
  const graduatedAt = graduated ? old?.graduatedAt || now : undefined;
  const market: Market = {
    token: row.token,
    verified: true,
    nativeQuote: true,
    phase: s.phase,
    readyToGraduate: s.curve?.ready || false,
    updatedAt: now,
    launchedAt: Number(row.launched_at),
    price,
    liquidity,
    feeBps,
    snipeBps,
    impactBps: 0,
    gasWei: BigInt(c.maxGasWei),
    exitCostBps: feeBps,
    progressBps,
    lastProgressAt,
    graduatedAt,
    samples,
    retention,

  };
  if (options.record !== false)
    await db.query(
      "UPDATE markets SET snapshot=$1,updated_at=now() WHERE token=$2 AND EXISTS(SELECT 1 FROM chain_blocks WHERE number=$3 AND hash=$4) AND (SELECT max(block_number) FROM market_samples WHERE token=$2)=CAST($3 AS BIGINT)",
      [json(market), row.token, block.number.toString(), block.hash],
    );
  return market;
}
