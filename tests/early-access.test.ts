import { beforeAll, afterAll, expect, it } from "vitest";
import { openDb, migrate, type DB } from "../server/db";
import { createApp } from "../server/api";
import { getAddress } from "viem";
let db: DB, app: Awaited<ReturnType<typeof createApp>>;
const origin = "http://127.0.0.1:5173";
const wallet = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
beforeAll(async () => { db = await openDb(); await migrate(db); app = await createApp(db, origin); });
afterAll(async () => { await app.close(); await db.close(); });
function submit(value: string, requestOrigin = origin) {
  return app.inject({ method: "POST", url: "/api/early-access", headers: { origin: requestOrigin }, payload: { wallet: value } });
}
it("persists an unauthenticated application and deduplicates normalized addresses", async () => {
  expect((await submit(` ${wallet} `)).json()).toEqual({ received: true });
  expect((await submit(getAddress(wallet))).statusCode).toBe(200);
  const rows = (await db.query("SELECT * FROM early_access_requests WHERE wallet=$1", [wallet])).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("pending");
  expect(rows[0].created_at).toBeTruthy();
  await app.close();
  app = await createApp(db, origin);
  expect((await submit(wallet)).json()).toEqual({ received: true });
  expect((await db.query("SELECT * FROM early_access_requests")).rows).toHaveLength(1);
});
it("rejects malformed and zero addresses and untrusted origins", async () => {
  expect((await submit("not-a-wallet")).statusCode).toBe(400);
  expect((await submit("0x" + "0".repeat(40))).statusCode).toBe(400);
  expect((await submit(wallet, "https://other.example")).statusCode).toBe(403);
  expect((await db.query("SELECT * FROM early_access_requests")).rows).toHaveLength(1);
});
it("does not expose the application list and limits submissions", async () => {
  expect((await app.inject("/api/early-access")).statusCode).not.toBe(200);
  let status = 0;
  for (let i = 0; i < 12; i++) status = (await submit(wallet)).statusCode;
  expect(status).toBe(429);
});
