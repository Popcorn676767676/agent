import { afterEach, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, zeroAddress } from "viem";
import { d1Fixture } from "./d1-fixture";
import { json } from "../server/db";
import { readMarket } from "../server/market-reader";
import { collectionTargets } from "../server/market-collector";
import { curveAbi } from "../server/pons";
import { DEFAULT_CONFIG } from "../shared/config";
import { history, evaluate } from "../shared/strategy";
import { account } from "./fixtures";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const token = "0x0000000000000000000000000000000000000001";
const curve = "0x0000000000000000000000000000000000000002";
const manager = "0x0000000000000000000000000000000000000003";
const manifest = { contracts: { poolManager: { address: manager } } } as any;
const config = { ...DEFAULT_CONFIG, plan: "Trend Rider" as const };

it("watch history cannot be starved by hundreds of discovery candidates or an old held position", () => {
  const illiquid = Array.from({ length: 404 }, (_, i) => ({
    token: `cold${i}`,
    snapshot: { liquidity: "0", updatedAt: i },
  }));
  const liquid = {
    token: "liquid",
    snapshot: { liquidity: config.minLiquidityWei, updatedAt: 99 },
  };
  const held = {
    token: "held",
    launched_at: 0,
    snapshot: { liquidity: "0", updatedAt: 200 },
  };
  const markets = [...illiquid, liquid, held];
  expect(
    collectionTargets(
      markets,
      [{ config } as any],
      [{ token: "held" }],
      "watch",
    ).map((m) => m.token),
  ).toEqual(["held", "liquid"]);
  expect(
    collectionTargets(
      markets,
      [{ config } as any],
      [{ token: "held" }],
      "discovery",
    ).map((m) => m.token),
  ).toEqual(["cold0", "cold1", "cold2", "cold3"]);
});

it("collects a full fresh history independently of execution, counts real events once and preserves strategy gates", async () => {
  vi.stubEnv("MARKET_DATA_MODE", "live-window");
  const { db } = await d1Fixture();
  let time = 1700000000,
    height = 100n;
  vi.spyOn(Date, "now").mockImplementation(() => time * 1000);
  const blocks = new Map<string, any>();
  const row = { token, curve, launched_at: time - 1000, snapshot: null };
  const adapter = {
    client: {
      getBlock: async ({ blockNumber }: any) => blocks.get(String(blockNumber)),
    },
    state: async () => ({
      launch: {
        poolFee: 100,
        tickSpacing: 1,
        graduationThreshold: 100n * 10n ** 18n,
      },
      phase: "curve",
      curve: {
        quoteReserve: 10n ** 18n + BigInt(time - 1700000000) * 10n ** 15n,
        tokenReserve: 10n ** 21n,
        realReserve: 2n * 10n ** 18n,
        feeBps: 0n,
        creatorTaxBps: 0n,
        snipeBps: 0n,
        ready: false,
      },
    }),
  } as any;
  async function advance() {
    const hash = `0x${height.toString(16).padStart(64, "0")}`;
    blocks.set(String(height), {
      number: height,
      timestamp: BigInt(time),
      hash,
    });
    await db.query(
      "INSERT INTO chain_blocks(number,hash,timestamp) VALUES($1,$2,$3)",
      [height.toString(), hash, time],
    );
    await db.query(
      "INSERT INTO checkpoints(name,block_number,block_hash) VALUES('pons',$1,$2) ON CONFLICT(name) DO UPDATE SET block_number=$1,block_hash=$2",
      [height.toString(), hash],
    );
  }
  try {
    await db.query(
      "INSERT INTO markets(token,curve,launched_at,supported) VALUES($1,$2,$3,true)",
      [token, curve, row.launched_at],
    );
    let m: any;
    for (let i = 0; i <= 15; i++) {
      time = 1700000000 + i * 20;
      height = 100n + BigInt(i);
      await advance();
      if (i > 0)
        await db.query(
          "INSERT INTO chain_events(block_number,block_hash,tx_hash,log_index,address,topics,data) VALUES($1,$2,$3,0,$4,$5,$6)",
          [
            height.toString(),
            blocks.get(String(height)).hash,
            `tx-${i}`,
            curve,
            json(
              encodeEventTopics({
                abi: curveAbi,
                eventName: "CurveBuy",
                args: { buyer: zeroAddress, recipient: token },
              }),
            ),
            encodeAbiParameters(
              [
                { type: "uint256" },
                { type: "uint256" },
                { type: "uint256" },
                { type: "uint256" },
              ],
              [10n ** 17n, 1n, 0n, 0n],
            ),
          ],
        );
      m = await readMarket(db, adapter, row, token, config, {
        verifiedManifest: manifest,
      });
    }
    expect(m.samples).toHaveLength(16);
    expect(history(config, m, time)).toMatchObject({
      trades: 15,
      volume: 15n * 10n ** 17n,
    });
    expect(evaluate(config, m, account(), time).action).toBe("buy");
    const count = await db.query("SELECT count(*) AS n FROM market_samples");
    await readMarket(db, adapter, row, token, config, {
      verifiedManifest: manifest,
    });
    expect(
      (await db.query("SELECT count(*) AS n FROM market_samples")).rows,
    ).toEqual(count.rows);
    time += 20;
    height++;
    await advance();
    const readOnly = await readMarket(db, adapter, row, token, config, {
      verifiedManifest: manifest,
      record: false,
    });
    expect(
      (await db.query("SELECT count(*) AS n FROM market_samples")).rows,
    ).toEqual(count.rows);
    expect(
      evaluate(
        { ...config, minLiquidityWei: "999000000000000000000" },
        readOnly,
        account(),
        time,
      ).action,
    ).toBe("skip");
    // A concurrent collector can advance while this reader is evaluating an
    // older confirmed block. Never mix those later observations into its signal.
    await db.query(
      "INSERT INTO market_samples(token,block_number,at,price,volume,trades) VALUES($1,$2,$3,'999999999999999999999','0',0)",
      [token, (height + 1n).toString(), time],
    );
    const aligned = await readMarket(db, adapter, row, token, config, {
      verifiedManifest: manifest,
      record: false,
    });
    expect(
      aligned.samples.some((s) => s.price === 999999999999999999999n),
    ).toBe(false);
    await db.query("DELETE FROM market_samples WHERE block_number=$1", [
      (height + 1n).toString(),
    ]);
    time += 31;
    await expect(
      readMarket(db, adapter, row, token, config, {
        verifiedManifest: manifest,
      }),
    ).rejects.toThrow("stale");
    expect(
      (await db.query("SELECT count(*) AS n FROM market_samples")).rows,
    ).toEqual(count.rows);
  } finally {
    await db.close();
  }
});

it("never records observations whose indexed anchor was removed or whose RPC block changed", async () => {
  vi.stubEnv("MARKET_DATA_MODE", "live-window");
  const { db } = await d1Fixture();
  const now = Math.floor(Date.now() / 1000);
  const row = { token, curve, launched_at: now - 1000, snapshot: null };
  const adapter = {
    client: {
      getBlock: vi.fn().mockResolvedValue({
        number: 10n,
        timestamp: BigInt(now),
        hash: "canonical",
      }),
    },
    state: async () => ({
      launch: { poolFee: 100, tickSpacing: 1, graduationThreshold: 100n },
      phase: "curve",
      curve: {
        quoteReserve: 100n,
        tokenReserve: 100n,
        realReserve: 100n,
        feeBps: 0n,
        creatorTaxBps: 0n,
        snipeBps: 0n,
        ready: false,
      },
    }),
  } as any;
  try {
    await db.query("INSERT INTO checkpoints VALUES('pons',10,'canonical')");
    await db.query(
      "INSERT INTO markets(token,curve,launched_at,supported) VALUES($1,$2,$3,true)",
      [token, curve, row.launched_at],
    );
    await readMarket(db, adapter, row, token, config, {
      verifiedManifest: manifest,
    });
    expect((await db.query("SELECT * FROM market_samples")).rows).toHaveLength(
      0,
    );
    adapter.client.getBlock
      .mockResolvedValueOnce({
        number: 10n,
        timestamp: BigInt(now),
        hash: "canonical",
      })
      .mockResolvedValueOnce({
        number: 10n,
        timestamp: BigInt(now),
        hash: "reorg",
      });
    await expect(
      readMarket(db, adapter, row, token, config, {
        verifiedManifest: manifest,
      }),
    ).rejects.toThrow("reorganized");
    expect((await db.query("SELECT * FROM market_samples")).rows).toHaveLength(
      0,
    );
  } finally {
    await db.close();
  }
});

it("discovery rotates failed reads instead of retrying the same broken markets forever", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({
    token: `new${i}`,
    snapshot: null,
  }));
  const tried = new Map(
    rows.slice(0, 4).map((m) => [m.token, 100] as [string, number]),
  );
  expect(
    collectionTargets(rows, [{ config } as any], [], "discovery", tried).map(
      (m) => m.token,
    ),
  ).toEqual(["new4", "new5", "new6", "new7"]);
});
