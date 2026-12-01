import { it, expect, vi } from "vitest";
import { logRangeLimit, logsInRanges } from "../server/rpc-logs";
import { indexOnce } from "../server/indexer";
import { FACTORY, POOL_MANAGER } from "../server/pons";

it.each([
  ["live-window", 5, true],
  ["live-window", 90, false],
  ["live-window", -30, false],
  ["archive", 5, false],
])(
  "uses committed coverage freshness for %s at age %s while continuing catch-up",
  async (mode, age, healthy) => {
    vi.stubEnv("MARKET_DATA_MODE", mode as string);
    try {
      const query = vi.fn().mockResolvedValue({ rows: [] });
      const db: any = { query, transaction: async (fn: any) => fn(db) };
      const result = await indexOnce(
        db,
        {
          getChainId: async () => 4663,
          getBlockNumber: async () => 1100n,
          getLogs: async () => [],
          getBlock: async ({ blockNumber }: any) => ({
            number: blockNumber,
            hash: `hash-${blockNumber}`,
            parentHash: `hash-${blockNumber - 1n}`,
            timestamp: BigInt(Math.floor(Date.now() / 1000) - Number(age)),
          }),
        } as any,
        1000n,
        12n,
        100n,
        10n,
      );
      expect(result).toEqual({ caughtUp: false });
      const heartbeat = query.mock.calls.find(([sql]) =>
        sql.startsWith("INSERT INTO heartbeats"),
      );
      expect(heartbeat?.[1]).toEqual([
        "indexer",
        healthy,
        "Indexed confirmed block 1009; target 1088; remaining 79",
      ]);
      expect(
        query.mock.calls.some(([sql]) =>
          sql.startsWith("INSERT INTO checkpoints"),
        ),
      ).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("splits a provider result-limit rejection without dropping or duplicating a range", async () => {
  const completed: bigint[] = [];
  const getLogs = vi.fn(async ({ fromBlock, toBlock }: any) => {
    if (toBlock - fromBlock > 1n)
      throw { details: "logs matched by query exceeds limit of 10000" };
    for (let i = fromBlock; i <= toBlock; i++) completed.push(i);
    return [];
  });
  await logsInRanges(
    { getLogs } as any,
    { address: FACTORY, fromBlock: 1n, toBlock: 7n },
    10000n,
  );
  expect(completed).toEqual([1n, 2n, 3n, 4n, 5n, 6n, 7n]);
  const rejected = vi.fn().mockRejectedValue(new Error("network unavailable"));
  await expect(
    logsInRanges(
      { getLogs: rejected } as any,
      { address: FACTORY, fromBlock: 1n, toBlock: 7n },
      10000n,
    ),
  ).rejects.toThrow("network unavailable");
  expect(rejected).toHaveBeenCalledTimes(1);
});

it("covers inclusive block boundaries without gaps or overlap for every address selection", async () => {
  for (const address of [FACTORY, POOL_MANAGER, [FACTORY, POOL_MANAGER]]) {
    const calls: [bigint, bigint][] = [];
    const getLogs = vi.fn(
      async (q: { address: unknown; fromBlock: bigint; toBlock: bigint }) => {
        expect(q.address).toEqual(address);
        expect(q.toBlock - q.fromBlock + 1n).toBeLessThanOrEqual(10n);
        calls.push([q.fromBlock, q.toBlock]);
        return [{ blockNumber: q.fromBlock }];
      },
    );
    const logs = await logsInRanges(
      { getLogs } as any,
      { address, fromBlock: 1000n, toBlock: 1024n },
      10n,
    );
    expect(calls).toEqual([
      [1000n, 1009n],
      [1010n, 1019n],
      [1020n, 1024n],
    ]);
    expect(logs.map((l) => l.blockNumber)).toEqual([1000n, 1010n, 1020n]);
  }
});

it("does not advance an index checkpoint when any RPC subrange fails", async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const transaction = vi.fn();
  const getLogs = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("provider unavailable"));
  await expect(
    indexOnce(
      { query, transaction } as any,
      {
        getChainId: async () => 4663,
        getBlockNumber: async () => 1100n,
        getLogs,
      } as any,
      1000n,
      12n,
      10n,
    ),
  ).rejects.toThrow("provider unavailable");
  expect(getLogs).toHaveBeenCalledTimes(2);
  expect(transaction).not.toHaveBeenCalled();
  expect(query.mock.calls.every(([sql]) => sql.startsWith("SELECT"))).toBe(
    true,
  );
});

it("validates transport limits before network calls and keeps the legacy default", async () => {
  expect(logRangeLimit()).toBe(100n);
  expect(logRangeLimit("10")).toBe(10n);
  expect(logRangeLimit("10000")).toBe(10000n);
  for (const bad of ["0", "-1", "1.5", "10001", "ten", "Infinity"])
    expect(() => logRangeLimit(bad)).toThrow();
  const getLogs = vi.fn();
  await expect(
    logsInRanges(
      { getLogs } as any,
      { address: FACTORY, fromBlock: 1n, toBlock: 1n },
      0n,
    ),
  ).rejects.toThrow();
  expect(getLogs).not.toHaveBeenCalled();
  await logsInRanges(
    { getLogs } as any,
    { address: FACTORY, fromBlock: 2n, toBlock: 1n },
    10n,
  );
  expect(getLogs).not.toHaveBeenCalled();
});
