import { randomUUID } from "node:crypto";
import { keccak256, toHex } from "viem";
import type { DB } from "./db";
import { json } from "./db";
import { canonical } from "../shared/canonical";
import { agentInput } from "../shared/config";
export async function createAgent(
  db: DB,
  owner: string,
  input: unknown,
  key: string,
) {
  const { profile, config } = agentInput.parse(input);
  const digest = keccak256(toHex(canonical({ profile, config })));
  const previous = async () => {
    const row = (
      await db.query(
        "SELECT a.*,r.digest FROM create_requests r JOIN agents a ON a.id=r.agent_id WHERE r.owner=$1 AND r.request_key=$2",
        [owner, key],
      )
    ).rows[0];
    if (row && row.digest !== digest)
      throw new Error(
        "This save request already created different settings. Reload your agent list.",
      );
    return row;
  };
  const found = await previous();
  if (found) return found;
  const id = randomUUID();
  try {
    await db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO agents(id,owner,profile,config) VALUES($1,$2,$3,$4)",
        [id, owner, json(profile), json(config)],
      );
      await tx.query(
        "INSERT INTO configurations(agent_id,version,config,hash) VALUES($1,1,$2,$3)",
        [id, json(config), keccak256(toHex(canonical(config)))],
      );
      await tx.query("INSERT INTO jobs(agent_id) VALUES($1)", [id]);
      await tx.query(
        "INSERT INTO create_requests(owner,request_key,agent_id,digest) VALUES($1,$2,$3,$4)",
        [owner, key, id, digest],
      );
    });
  } catch (e) {
    const existing = await previous();
    if (existing) return existing;
    throw e;
  }
  return (await db.query("SELECT * FROM agents WHERE id=$1", [id])).rows[0];
}
