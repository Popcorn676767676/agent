import { beforeAll, afterAll, it, expect } from "vitest";
import { openDb, migrate, json, type DB } from "../server/db";
import { claimJob, settleFill, reconcile } from "../server/worker";
import { rollback, holderRetention } from "../server/indexer";
import { config } from "./fixtures";
import { PonsAdapter } from "../server/pons";
let db: DB;
beforeAll(async () => {
  db = await openDb();
  await migrate(db);
  await db.query(
    "INSERT INTO agents(id,owner,profile,config,status) VALUES('a','owner',$1,$2,'active')",
    [json({ name: "Test", description: "", avatar: "lime" }), json(config())],
  );
  await db.query("INSERT INTO jobs(agent_id) VALUES('a')");
});
afterAll(async () => {
  await db.close();
});
it("claims a single durable job across concurrent workers and recovers expired leases", async () => {
  const results = await Promise.all([claimJob(db, "one"), claimJob(db, "two")]);
  expect(results.filter(Boolean)).toHaveLength(1);
  await db.query("UPDATE jobs SET lease_until=now()-interval '1 second'");
  expect(await claimJob(db, "restart")).toBe("a");
});
it("reconciles actual fills once even after restart", async () => {
  await db.query(
    "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('t','a',1,'unique','token','buy','submitted','{}')",
  );
  const tx = { id: "t", agent_id: "a", token: "token", side: "buy" };
  const fill = { tokens: 1000n, quote: 100n, fees: 2n, gas: 10n };
  await settleFill(db, tx, fill, { blockNumber: "10" });
  await settleFill(db, tx, fill, { blockNumber: "10" });
  expect(
    (await db.query("SELECT quantity,cost_wei FROM positions")).rows[0],
  ).toMatchObject({ quantity: "1000", cost_wei: "110" });
  expect((await db.query("SELECT * FROM fills")).rows).toHaveLength(1);
});
it("does not resend delayed or replaced unknown transactions", async () => {
  await db.query(
    "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent,hash) VALUES('pending','a',1,'pending','token','buy','submitted','{}','0xabc')",
  );
  let sent = 0;
  const adapter = new PonsAdapter({
    getTransactionReceipt: async () => {
      throw Object.assign(new Error("not found"), {
        name: "TransactionReceiptNotFoundError",
      });
    },
    sendRawTransaction: async () => sent++,
  } as any);
  await reconcile(db, adapter);
  expect(sent).toBe(0);
  expect(
    (await db.query("SELECT status FROM transactions WHERE id='pending'"))
      .rows[0].status,
  ).toBe("submitted");
});
it("RPC failures do not become successful receipts", async () => {
  const a = new PonsAdapter({
    getTransactionReceipt: async () => {
      throw new Error("RPC offline");
    },
  } as any);
  await expect(reconcile(db, a)).rejects.toThrow("RPC offline");
});
it("reverted transaction pauses execution with factual error", async () => {
  const a = new PonsAdapter({
    getTransactionReceipt: async () => ({
      status: "reverted",
      blockNumber: 11n,
    }),
  } as any);
  await reconcile(db, a);
  expect(
    (await db.query("SELECT status FROM transactions WHERE id='pending'"))
      .rows[0].status,
  ).toBe("reverted");
  expect(
    (await db.query("SELECT status FROM agents WHERE id='a'")).rows[0].status,
  ).toBe("error");
});
it("deduplicates event identity and rolls reorg data back for review", async () => {
  for (let i = 0; i < 2; i++)
    await db.query(
      "INSERT INTO chain_events(block_number,block_hash,tx_hash,log_index,address,topics,data) VALUES(10,'hash','tx',0,'address','[]','0x') ON CONFLICT DO NOTHING",
    );
  expect((await db.query("SELECT * FROM chain_events")).rows).toHaveLength(1);
  await rollback(db, 10n);
  expect((await db.query("SELECT * FROM chain_events")).rows).toHaveLength(0);
  expect(
    (await db.query("SELECT status FROM transactions WHERE id='t'")).rows[0]
      .status,
  ).toBe("reorg_review");
});
it("holder retention uses transfer cohort and excludes protocol addresses", async () => {
  for (const [i, at, from, to, value] of [
    [0, 1, "zero", "alice", 10],
    [1, 1, "zero", "bob", 10],
    [2, 3, "alice", "bob", 10],
  ] as const)
    await db.query(
      "INSERT INTO transfers(token,block_number,at,tx_hash,log_index,sender,recipient,amount) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      ["token", i + 1, at, "t" + i, i, from, to, value],
    );
  expect((await holderRetention(db, "token", 2, 4, ["zero"]))?.bps).toBe(5000);
});
