import { it, expect } from "vitest";
import { d1Fixture } from "./d1-fixture";
import { rejectUnsignedTrade } from "../server/self-funded-signing";

it.each([false, true])("releases only an unsigned intent (signature committed: %s)", async (signed) => {
  const { db } = await d1Fixture();
  try {
    await db.query("INSERT INTO agents(id,owner,profile,config,status) VALUES('a','owner','{}','{}','active')");
    await db.query("INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('t','a',1,'key','token','buy','signing','{}')");
    if (signed) await db.query("INSERT INTO signer_requests(idempotency_key,digest,raw_tx,hash) VALUES('key','digest','{}','hash')");
    expect(await rejectUnsignedTrade(db, 'a', 'key')).toBe(!signed);
    expect((await db.query("SELECT status FROM transactions WHERE id='t'")).rows[0].status).toBe(signed ? 'signing' : 'rejected');
    // Delayed signing uses this exact gate and cannot sign a rejected intent.
    expect((await db.query("SELECT id FROM transactions WHERE idempotency_key='key' AND status='signing'")).rows.length).toBe(signed ? 1 : 0);
  } finally { await db.close(); }
});
