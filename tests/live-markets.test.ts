import { it, expect, vi, afterEach } from "vitest";
import { d1Fixture } from "./d1-fixture";
import { zeroAddress } from "viem";
import {
  indexLiveOnce,
  liveMarketStore,
  completeTransferHistory,
} from "../server/live-markets";
afterEach(() => vi.unstubAllEnvs());
const hash = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
function rpc() {
  let head = 5000n;
  const client = {
    getChainId: async () => 4663,
    getBlockNumber: async () => head,
    getBlock: vi.fn(async ({ blockNumber }: any) => ({
      number: blockNumber,
      hash: hash(blockNumber),
      parentHash: hash(blockNumber - 1n),
      timestamp: blockNumber,
    })),
    getLogs: vi.fn(async (_q: any): Promise<any[]> => []),
  };
  return {
    client,
    setHead: (n: bigint) => {
      head = n;
    },
  };
}
it("keeps archival checkpoints separate and resumes a fixed contiguous live window after outages", async () => {
  const { db } = await d1Fixture();
  const { client, setHead } = rpc();
  const live = liveMarketStore(db);
  try {
    await db.query("INSERT INTO checkpoints VALUES('pons',42,'archive')");
    expect(await indexLiveOnce(db, client as any)).toEqual({ caughtUp: false });
    expect(await indexLiveOnce(db, client as any)).toEqual({ caughtUp: true });
    expect(
      (await db.query("SELECT * FROM checkpoints")).rows[0].block_number,
    ).toBe(42);
    const anchor = (
      await live.query("SELECT * FROM checkpoints WHERE name='coverage-start'")
    ).rows[0];
    expect(anchor.block_number).toBe(3988);
    setHead(9000n);
    client.getLogs.mockRejectedValueOnce(new Error("provider down"));
    await expect(indexLiveOnce(db, client as any)).rejects.toThrow(
      "provider down",
    );
    expect(
      (await live.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0]
        .block_number,
    ).toBe(4988);
    await indexLiveOnce(db, client as any);
    expect(
      (await live.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0]
        .block_number,
    ).toBe(5988);
    expect(
      (
        await live.query(
          "SELECT * FROM checkpoints WHERE name='coverage-start'",
        )
      ).rows[0],
    ).toEqual(anchor);
    expect(client.getLogs.mock.calls.at(-1)?.[0].fromBlock).toBe(4989n);
  } finally {
    await db.close();
  }
});
it("rejects reorganized coverage anchors and never represents incomplete holder history as complete", async () => {
  vi.stubEnv("MARKET_DATA_MODE", "live-window");
  const { db } = await d1Fixture();
  const { client } = rpc();
  const live = liveMarketStore(db);
  try {
    expect(await completeTransferHistory(live, 6000)).toBe(false);
    await indexLiveOnce(db, client as any);
    expect(await completeTransferHistory(live, 3000)).toBe(false);
    expect(await completeTransferHistory(live, 3988)).toBe(false);
    expect(await completeTransferHistory(live, 3989)).toBe(true);
    client.getBlock.mockImplementationOnce(async ({ blockNumber }: any) => ({
      number: blockNumber,
      hash: "changed",
      parentHash: hash(blockNumber - 1n),
      timestamp: blockNumber,
    }));
    await expect(indexLiveOnce(db, client as any)).rejects.toThrow(
      "anchor reorganized",
    );
    expect(
      (await live.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0]
        .block_number,
    ).toBe(4987);
  } finally {
    await db.close();
  }
});
it("recovers a long RPC outage in bounded contiguous ranges without skipping a failed range", async () => {
  const { db } = await d1Fixture();
  const { client, setHead } = rpc();
  const live = liveMarketStore(db);
  const checkpoint = async () => (await live.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0];
  try {
    await indexLiveOnce(db, client as any,12n,10000n,200n);
    const before = await checkpoint();
    const anchor = (await live.query("SELECT * FROM checkpoints WHERE name='coverage-start'")).rows[0];
    setHead(50000n);
    client.getLogs.mockRejectedValueOnce(new Error("archive unavailable"));
    await expect(indexLiveOnce(db,client as any,12n,10000n,200n)).rejects.toThrow("archive unavailable");
    expect(await checkpoint()).toEqual(before);
    await indexLiveOnce(db,client as any,12n,10000n,200n);
    expect((await checkpoint()).block_number).toBe(before.block_number+1000);
    expect(client.getLogs.mock.calls.at(-1)?.[0].fromBlock).toBe(BigInt(before.block_number)+1n);
    expect(client.getLogs.mock.calls.at(-1)?.[0].toBlock).toBe(BigInt(before.block_number)+1000n);
    expect((await live.query("SELECT * FROM checkpoints WHERE name='coverage-start'")).rows[0]).toEqual(anchor);
  } finally { await db.close(); }
});

it("uses bounded smaller live batches near head and larger contiguous batches to recover outages", async () => {
  const { db } = await d1Fixture();
  const { client, setHead } = rpc();
  const live = liveMarketStore(db);
  try {
    await indexLiveOnce(db, client as any, 12n, 1000n, 200n);
    await indexLiveOnce(db, client as any, 12n, 1000n, 200n);
    setHead(5100n);
    await indexLiveOnce(db, client as any, 12n, 1000n, 200n);
    expect(
      (
        await live.query(
          "SELECT block_number FROM checkpoints WHERE name='pons'",
        )
      ).rows[0].block_number,
    ).toBe(5088);
    setHead(9000n);
    await indexLiveOnce(db, client as any, 12n, 1000n, 200n);
    expect(
      (
        await live.query(
          "SELECT block_number FROM checkpoints WHERE name='pons'",
        )
      ).rows[0].block_number,
    ).toBe(6088);
    expect(client.getLogs.mock.calls.at(-1)?.[0].fromBlock).toBe(5089n);
  } finally {
    await db.close();
  }
});

it("retains every verified address and pool filter across grouped log requests", async () => {
  const { db } = await d1Fixture();
  const { client } = rpc();
  const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  const tokens = Array.from({ length: 1001 }, (_, i) => address(i + 1));
  const curves = tokens.map((_, i) => address(i + 2001));
  (client as any).readContract = async ({ args }: any) => ({
    exists: true,
    token: args[0],
    curve: curves[tokens.indexOf(args[0])],
    pairToken: zeroAddress,
    poolFee: 100,
    tickSpacing: 1,
  });
  try {
    for (let i = 0; i < tokens.length; i++)
      await db.query(
        "INSERT INTO live_markets(token,curve,launched_at,supported) VALUES($1,$2,1,true)",
        [tokens[i], curves[i]],
      );
    await indexLiveOnce(db, client as any);
    const calls = client.getLogs.mock.calls.map(([q]) => q);
    const addressGroups = calls.filter((q) => Array.isArray(q.address));
    expect(addressGroups.map((q) => q.address.length)).toEqual([1000, 1000, 2]);
    expect(addressGroups.flatMap((q) => q.address).sort()).toEqual(
      [...tokens, ...curves].sort(),
    );
    const pools = calls.filter((q) => q.args?.id);
    expect(pools.map((q) => q.args.id.length)).toEqual([998, 3]);
    expect(pools.every(q => q.args.id.length + 2 <= 1000)).toBe(true);
    expect(new Set(pools.flatMap((q) => q.args.id)).size).toBe(1001);
    expect(
      calls.every((q) => q.fromBlock === 3988n && q.toBlock === 4987n),
    ).toBe(true);
  } finally {
    await db.close();
  }
});

it("consumes a 350-block near-head backlog in one contiguous commit", async () => {
  const { db } = await d1Fixture();
  const { client, setHead } = rpc();
  try {
    await indexLiveOnce(db, client as any, 12n, 1000n, 200n);
    await indexLiveOnce(db, client as any, 12n, 1000n, 200n);
    setHead(5350n);
    expect(await indexLiveOnce(db, client as any, 12n, 1000n, 200n)).toEqual({
      caughtUp: true,
    });
    expect(client.getLogs.mock.calls.at(-1)?.[0]).toMatchObject({
      fromBlock: 4989n,
      toBlock: 5338n,
    });
  } finally {
    await db.close();
  }
});
