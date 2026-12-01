import { it, expect, vi } from "vitest";
import { d1Fixture } from "./d1-fixture";
import { databaseRequest } from "../cloudflare/d1-service";
import { openD1, D1Conflict } from "../server/d1-db";
import { settleFill } from "../server/worker";
import { indexOnce, rollback } from "../server/indexer";
import { config } from "./fixtures";
import { POOL_MANAGER } from "../server/pons";
it("requests only Swap logs for registered native PONS pools, not the shared manager's full history", async () => {
  const { db } = await d1Fixture();
  const token = "0x" + "ab".repeat(20),
    curve = "0x" + "cd".repeat(20);
  const calls: any[] = [];
  const hash = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
  try {
    await db.query(
      "INSERT INTO markets(token,curve,launched_at,supported) VALUES($1,$2,1,true)",
      [token, curve],
    );
    await indexOnce(
      db,
      {
        getChainId: async () => 4663,
        getBlockNumber: async () => 10n,
        getLogs: async (q: any) => {
          calls.push(q);
          return [];
        },
        readContract: async () => ({
          exists: true,
          token,
          curve,
          pairToken: "0x" + "00".repeat(20),
          poolFee: 0,
          tickSpacing: 60,
        }),
        getBlock: async ({ blockNumber }: any) => ({
          number: blockNumber,
          hash: hash(blockNumber),
          parentHash: hash(blockNumber - 1n),
          timestamp: blockNumber,
        }),
      } as any,
      1n,
      0n,
      10000n,
      10000n,
    );
    const manager = calls.filter((q) => q.address === POOL_MANAGER);
    expect(manager).toHaveLength(1);
    expect(manager[0].event.name).toBe("Swap");
    expect(manager[0].args.id).toHaveLength(1);
    expect(manager[0].args.id[0]).toMatch(/^0x[a-f0-9]{64}$/);
    expect(
      (await db.query("SELECT pool_id FROM markets")).rows[0].pool_id,
    ).toBe(manager[0].args.id[0]);
    // A new client represents a new process: no WeakMap cache is available.
    const readContract = vi
      .fn()
      .mockRejectedValue(
        new Error("RPC must not be needed for persisted pools"),
      );
    const restarted: any = {
      getChainId: async () => 4663,
      getBlockNumber: async () => 20n,
      getLogs: async (q: any) => {
        calls.push(q);
        return [];
      },
      readContract,
      getBlock: async ({ blockNumber }: any) => ({
        number: blockNumber,
        hash: hash(blockNumber),
        parentHash: hash(blockNumber - 1n),
        timestamp: blockNumber,
      }),
    };
    await indexOnce(db, restarted, 1n, 0n, 10000n, 10000n);
    expect(readContract).not.toHaveBeenCalled();
    expect(
      calls.filter((q) => q.address === POOL_MANAGER).at(-1).args.id,
    ).toEqual(manager[0].args.id);
    await rollback(db, 11n);
    expect((await db.query("SELECT pool_id FROM markets")).rows).toEqual([]);
  } finally {
    await db.close();
  }
});
it("indexes bounded confirmed batches and keeps the checkpoint unchanged on an oversized block", async () => {
  const { db } = await d1Fixture();
  const hash = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
  const client = {
    getChainId: async () => 4663,
    getBlockNumber: async () => 10n,
    getLogs: async (_query: any): Promise<any[]> => [],
    getBlock: async ({ blockNumber }: any) => ({
      number: blockNumber,
      hash: hash(blockNumber),
      parentHash: hash(blockNumber - 1n),
      timestamp: 100n + blockNumber,
    }),
  };
  try {
    await indexOnce(db, client as any, 1n, 0n, 10n, 5n);
    expect(
      (await db.query("SELECT block_number FROM checkpoints")).rows[0]
        .block_number,
    ).toBe(5);
    client.getLogs = async () =>
      Array.from({ length: 6000 }, (_, i) => ({
        blockNumber: 6n,
        blockHash: hash(6n),
        transactionHash: hash(BigInt(i + 1)),
        logIndex: i,
        address: "0x0000000000000000000000000000000000000001",
        topics: [],
        data: "0x",
      }));
    await expect(indexOnce(db, client as any, 1n, 0n, 10n)).rejects.toThrow(
      "batch limit exceeded",
    );
    expect(
      (await db.query("SELECT block_number FROM checkpoints")).rows[0]
        .block_number,
    ).toBe(5);
    expect((await db.query("SELECT * FROM chain_events")).rows).toHaveLength(0);
    expect((await db.query("SELECT * FROM chain_blocks")).rows).toHaveLength(2);
  } finally {
    await db.close();
  }
});

it("commits a dense block in bounded multi-row inserts without dropping events", async () => {
  const { db } = await d1Fixture();
  const hash = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
  const events = Array.from({ length: 401 }, (_, i) => ({
    blockNumber: 1n,
    blockHash: hash(1n),
    transactionHash: hash(BigInt(i + 1)),
    logIndex: i,
    address: "0x0000000000000000000000000000000000000001",
    topics: [],
    data: "0x",
  }));
  const client = {
    getChainId: async () => 4663,
    getBlockNumber: async () => 1n,
    getLogs: async () => events,
    getBlock: async ({ blockNumber }: any) => ({
      number: blockNumber,
      hash: hash(blockNumber),
      parentHash: hash(blockNumber - 1n),
      timestamp: 100n,
    }),
  };
  try {
    await indexOnce(db, client as any, 1n, 0n, 10n, 1n);
    expect((await db.query("SELECT * FROM chain_events")).rows).toHaveLength(
      401,
    );
    expect(
      (await db.query("SELECT block_number FROM checkpoints")).rows[0]
        .block_number,
    ).toBe(1);
    // Repeating the confirmed head is idempotent.
    await indexOnce(db, client as any, 1n, 0n, 10n, 1n);
    expect((await db.query("SELECT * FROM chain_events")).rows).toHaveLength(
      401,
    );
  } finally {
    await db.close();
  }
});

it("rolls the entire batch back on a stale revision or constraint failure", async () => {
  const { db, transport } = await d1Fixture();
  try {
    const old = await transport({
      op: "read",
      statement: { sql: "SELECT 1", params: [] },
    });
    await db.query(
      "INSERT INTO checkpoints(name,block_number,block_hash) VALUES('a',1,'hash')",
    );
    await expect(
      transport({
        op: "commit",
        revision: old.revision,
        statements: [{ sql: "DELETE FROM checkpoints", params: [] }],
      }),
    ).rejects.toBeInstanceOf(D1Conflict);
    await expect(
      db.transaction(async (tx) => {
        await tx.query("DELETE FROM checkpoints");
        await tx.query(
          "INSERT INTO checkpoints(name,block_number,block_hash) VALUES('b',2,NULL)",
        );
      }),
    ).rejects.toThrow();
    expect((await db.query("SELECT name FROM checkpoints")).rows).toEqual([
      { name: "a" },
    ]);
  } finally {
    await db.close();
  }
});
it("does not retry a mutation after an ambiguous response", async () => {
  const fixture = await d1Fixture();
  let commits = 0;
  const db = openD1(async (request) => {
    const result = await fixture.transport(request);
    if (request.op === "commit") {
      commits++;
      throw new Error("Response lost after commit");
    }
    return result;
  });
  try {
    await expect(
      db.transaction((tx) =>
        tx.query("INSERT INTO checkpoints VALUES('once',1,'h')"),
      ),
    ).rejects.toThrow("Response lost");
    expect(commits).toBe(1);
    expect(
      (await fixture.db.query("SELECT * FROM checkpoints")).rows,
    ).toHaveLength(1);
  } finally {
    await fixture.db.close();
  }
});
it("rejects unauthenticated SQL, DDL, revision manipulation and multiple statements", async () => {
  const { db, env } = await d1Fixture();
  try {
    expect(
      (
        await databaseRequest(
          new Request("http://loopi-db.internal/query", { method: "POST" }),
          env,
        )
      ).status,
    ).toBe(401);
    for (const sql of [
      "DELETE FROM _loopi_revision",
      "DROP TABLE agents",
      "DELETE FROM agents; DELETE FROM sessions",
    ]) {
      const response = await databaseRequest(
        new Request("http://loopi-db.internal/query", {
          method: "POST",
          headers: { authorization: `Bearer ${env.D1_AUTH_TOKEN}` },
          body: JSON.stringify({
            op: "commit",
            revision: null,
            statements: [{ sql, params: [] }],
          }),
        }),
        env,
      );
      expect(response.status).toBe(400);
    }
  } finally {
    await db.close();
  }
});
it("rejects reads after buffered writes rather than returning incorrect state", async () => {
  const { db } = await d1Fixture();
  try {
    await expect(
      db.transaction(async (tx) => {
        await tx.query("INSERT INTO checkpoints VALUES('x',1,'h')");
        await tx.query("SELECT * FROM checkpoints");
      }),
    ).rejects.toThrow("reads before writes");
    expect((await db.query("SELECT * FROM checkpoints")).rows).toHaveLength(0);
  } finally {
    await db.close();
  }
});
it("keeps 78-digit money exact and settles concurrent receipts exactly once", async () => {
  const { db } = await d1Fixture();
  try {
    await db.query(
      "INSERT INTO agents(id,owner,profile,config) VALUES('a','owner',$1,$2)",
      [JSON.stringify({ name: "Test" }), JSON.stringify(config())],
    );
    await db.query(
      "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('t','a',1,'once','token','buy','submitted','{}')",
    );
    const tx = { id: "t", agent_id: "a", token: "token", side: "buy" };
    const quote = 10n ** 70n + 13n;
    const fill = { tokens: 10n ** 60n, quote, fees: 7n, gas: 11n };
    await Promise.all([
      settleFill(db, tx, fill, { blockNumber: "10" }),
      settleFill(db, tx, fill, { blockNumber: "10" }),
    ]);
    expect(
      (await db.query("SELECT cost_wei,quantity FROM positions")).rows[0],
    ).toEqual({
      cost_wei: (quote + 11n).toString(),
      quantity: fill.tokens.toString(),
    });
    expect((await db.query("SELECT * FROM fills")).rows).toHaveLength(1);
    expect(
      (
        await db.query(
          "SELECT COALESCE(sum(realized_wei),0)::text AS realized,COALESCE(sum(fees_wei),0)::text AS fees,COALESCE(sum(gas_wei),0)::text AS gas FROM fills WHERE agent_id=$1",
          ["a"],
        )
      ).rows[0],
    ).toEqual({ realized: "0", fees: "7", gas: "11" });
    const totals = await db.query(
      "SELECT COALESCE(sum(CASE WHEN side='buy' THEN quote_wei ELSE 0 END),0)::text AS spent,COALESCE(sum(CASE WHEN realized_wei<0 THEN -realized_wei ELSE 0 END),0)::text AS loss,count(*)::int AS trades,extract(epoch FROM max(at)) AS last FROM fills WHERE agent_id=$1 AND at>=date_trunc('day',now() AT TIME ZONE 'UTC')",
      ["a"],
    );
    expect(totals.rows[0]).toMatchObject({
      spent: quote.toString(),
      loss: "0",
      trades: 1,
    });
  } finally {
    await db.close();
  }
});
it("does not repeat an external signer callback after a revision conflict", async () => {
  const { db } = await d1Fixture();
  let signatures = 0;
  try {
    await expect(
      db.transaction(
        async (tx) => {
          await tx.query("SELECT * FROM checkpoints");
          signatures++;
          await db.query("INSERT INTO checkpoints VALUES('concurrent',1,'h')");
          await tx.query("INSERT INTO checkpoints VALUES('signed',2,'h')");
        },
        { retry: false },
      ),
    ).rejects.toBeInstanceOf(D1Conflict);
    expect(signatures).toBe(1);
    expect((await db.query("SELECT name FROM checkpoints")).rows).toEqual([
      { name: "concurrent" },
    ]);
  } finally {
    await db.close();
  }
});
