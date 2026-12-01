import { expect, it } from "vitest";
import { d1Fixture } from "./d1-fixture";
import { D1Conflict } from "../server/d1-db";
import { liveMarketStore } from "../server/live-markets";
import { heartbeat } from "../server/db";
import { indexOnce } from "../server/indexer";
import { FACTORY } from "../server/pons";

it("resumes after a header-limited batch without dropping later events", async () => {
  const { db } = await d1Fixture();
  const hash = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
  const client: any = {
    getChainId: async () => 4663,
    getBlockNumber: async () => 10n,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
      number: blockNumber,
      hash: hash(blockNumber),
      parentHash: hash(blockNumber - 1n),
      timestamp: 1n,
    }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
      [2n, 3n, 4n].filter((n) => n >= fromBlock && n <= toBlock).map((n) => ({
        blockNumber: n,
        blockHash: hash(n),
        transactionHash: hash(n + 10n),
        logIndex: 0,
        address: FACTORY,
        data: "0x",
        topics: [],
      })),
  };
  try {
    await expect(indexOnce(db, client, 1n, 0n, 100n, 100n, 3)).resolves.toMatchObject({ caughtUp: false });
    expect((await db.query("SELECT block_number FROM checkpoints WHERE name='pons'")).rows[0].block_number).toBe(3);
    await expect(indexOnce(db, client, 1n, 0n, 100n, 100n, 3)).resolves.toMatchObject({ caughtUp: true });
    expect((await db.query("SELECT block_number FROM chain_events ORDER BY block_number")).rows.map((r) => r.block_number)).toEqual([2, 3, 4]);
  } finally {
    await db.close();
  }
});

it("overlapping runtimes finish one canonical range without a permanent failure", async () => {
  const {db}=await d1Fixture();
  const hash=(n:bigint)=>`0x${n.toString(16).padStart(64,"0")}`;
  const client:any={getChainId:async()=>4663,getBlockNumber:async()=>10n,getLogs:async()=>[],getBlock:async({blockNumber}:any)=>({number:blockNumber,hash:hash(blockNumber),parentHash:hash(blockNumber-1n),timestamp:BigInt(Math.floor(Date.now()/1000))})};
  try {
    await Promise.all([indexOnce(db,client,1n,0n,100n,100n),indexOnce(db,client,1n,0n,100n,100n)]);
    expect((await db.query("SELECT block_number FROM checkpoints WHERE name='pons'")).rows[0].block_number).toBe(10);
  } finally {await db.close();}
});

it("commits index progress despite collector/heartbeat writes, with a canonical checkpoint guard", async () => {
  const { db } = await d1Fixture();
  const live = liveMarketStore(db);
  try {
    await live.query("INSERT INTO checkpoints VALUES('pons',10,'old')");
    await live.transaction(
      async (tx) => {
        await tx.query("SELECT * FROM checkpoints WHERE name='pons'");
        await db.query(
          "INSERT INTO heartbeats(service,ok,message) VALUES('worker',true,'running')",
        );
        await tx.query("INSERT INTO chain_blocks VALUES(11,'new',100)");
        await tx.query(
          "UPDATE checkpoints SET block_number=11,block_hash='new' WHERE name='pons'",
        );
      },
      { checkpoint: { table: "checkpoints", number: "10", hash: "old" } },
    );
    expect(
      (
        await live.query(
          "SELECT block_number FROM checkpoints WHERE name='pons'",
        )
      ).rows[0].block_number,
    ).toBe(11);
    expect((await db.query("SELECT * FROM chain_blocks")).rows).toHaveLength(0);
  } finally {
    await db.close();
  }
});
it("rejects a changed checkpoint atomically and cannot use index scope for financial mutations", async () => {
  const { db } = await d1Fixture();
  try {
    await db.query("INSERT INTO checkpoints VALUES('pons',10,'old')");
    await expect(
      db.transaction(
        async (tx) => {
          await db.query(
            "UPDATE checkpoints SET block_hash='reorg' WHERE name='pons'",
          );
          await tx.query("INSERT INTO chain_blocks VALUES(11,'new',100)");
          await tx.query(
            "UPDATE checkpoints SET block_number=11 WHERE name='pons'",
          );
        },
        {
          retry: false,
          checkpoint: { table: "checkpoints", number: "10", hash: "old" },
        },
      ),
    ).rejects.toBeInstanceOf(D1Conflict);
    expect((await db.query("SELECT * FROM chain_blocks")).rows).toHaveLength(0);
    await expect(
      db.transaction(
        async (tx) => {
          await tx.query("DELETE FROM agents");
        },
        { checkpoint: { table: "checkpoints", number: "10", hash: "reorg" } },
      ),
    ).rejects.toThrow();
  } finally {
    await db.close();
  }
});
it("initial index commits reject a checkpoint created concurrently", async () => {
  const { db } = await d1Fixture();
  try {
    await expect(
      db.transaction(
        async (tx) => {
          await db.query("INSERT INTO checkpoints VALUES('pons',1,'other')");
          await tx.query("INSERT INTO chain_blocks VALUES(2,'new',100)");
        },
        {
          retry: false,
          checkpoint: { table: "checkpoints", number: null, hash: null },
        },
      ),
    ).rejects.toBeInstanceOf(D1Conflict);
    expect((await db.query("SELECT * FROM chain_blocks")).rows).toHaveLength(0);
  } finally {
    await db.close();
  }
});
it("updates health and deduplicates alerts atomically without global read revisions", async () => {
  const { db } = await d1Fixture();
  try {
    await Promise.all(
      Array.from({ length: 8 }, () =>
        heartbeat(db, "collector", false, "offline"),
      ),
    );
    expect((await db.query("SELECT * FROM service_alerts")).rows).toHaveLength(
      1,
    );
    await heartbeat(db, "collector", true, "ready");
    expect(
      (await db.query("SELECT resolved FROM service_alerts")).rows[0].resolved,
    ).toBe(true);
    await expect(
      db.transaction((tx) => tx.query("SELECT * FROM agents"), {
        writeOnly: true,
      }),
    ).rejects.toThrow("Read forbidden");
  } finally {
    await db.close();
  }
});
