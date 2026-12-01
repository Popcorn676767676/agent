import { encodeAbiParameters, keccak256, zeroAddress, type PublicClient } from "viem";
import type { DB } from "./db";
import { FACTORY, HOOK, factoryAbi } from "./pons";
import { recordingMarketStore } from "./live-markets";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { readMontraPool } from "./montra";

// This is a separate, explicitly bounded data set, not a reset of live history.
// Import identities only: never reuse stale snapshots, samples or cohort data.
export async function prepareRecordingWindow(db: DB, client: PublicClient, confirmations = 12n) {
  const store = recordingMarketStore(db);
  if ((await store.query("SELECT * FROM checkpoints WHERE name='coverage-start'")).rows.length) return;
  if ((await db.query("SELECT id FROM agents WHERE status='active' LIMIT 1")).rows.length ||
      (await db.query("SELECT id FROM transactions WHERE status IN ('signing','signed','submitted') LIMIT 1")).rows.length)
    throw new Error("Pause agents and reconcile pending transactions before initializing recording coverage");
  const chain = await client.getChainId();
  if (chain !== 4663 && chain !== ELYSIUM_CHAIN_ID)
    throw new Error("Recording RPC chain mismatch");
  const head = await client.getBlockNumber();
  if (head <= confirmations + 1000n) throw new Error("Recording chain head unavailable");
  const start = head - confirmations - 1000n;
  const anchor = await client.getBlock({ blockNumber: start });
  const held = (await db.query("SELECT DISTINCT token FROM positions")).rows;
  const recent = (await db.query("SELECT * FROM live_markets WHERE supported=true ORDER BY launched_at DESC LIMIT 8")).rows;
  const candidates = new Map(recent.map(row => [String(row.token).toLowerCase(), row]));
  // Existing holdings must remain observable; never silently lose their exits.
  for (const position of held) {
    const token = String(position.token).toLowerCase();
    if (candidates.has(token)) continue;
    const row = (await db.query("SELECT * FROM live_markets WHERE token=$1 AND supported=true", [token])).rows[0];
    if (!row) throw new Error("Recording bootstrap cannot verify an existing holding");
    candidates.set(token, row);
  }
  if (candidates.size > 32) throw new Error("Recording bootstrap has too many held markets; preserve the existing index");
  const verified: any[] = [];
  for (const row of candidates.values()) {
    if (!/^0x[0-9a-f]{40}$/i.test(row.token) || !Number.isSafeInteger(Number(row.launched_at)))
      throw new Error("Invalid recording market identity");
    // Markets born after the anchor are discovered by the continuous log scan.
    if (Number(row.launched_at) > Number(anchor.timestamp)) continue;
    if (chain === ELYSIUM_CHAIN_ID) {
      const pool = await readMontraPool(client, row.token, start);
      if (!row.pool_id || pool.poolId !== row.pool_id)
        throw new Error("Recording Montra pool provenance mismatch");
      verified.push([row.token.toLowerCase(), zeroAddress, Number(row.launched_at), pool.poolId]);
      continue;
    }
    const launch = await client.readContract({ address: FACTORY, abi: factoryAbi,
      functionName: "getLaunchedToken", args: [row.token], blockNumber: start });
    if (!launch.exists || launch.token.toLowerCase() !== row.token.toLowerCase() ||
        launch.curve.toLowerCase() !== row.curve.toLowerCase() || launch.pairToken !== zeroAddress)
      throw new Error("Recording market provenance mismatch");
    const pool = keccak256(encodeAbiParameters(
      [{type:"address"},{type:"address"},{type:"uint24"},{type:"int24"},{type:"address"}],
      [zeroAddress, launch.token, launch.poolFee, launch.tickSpacing, HOOK]));
    verified.push([row.token.toLowerCase(), row.curve.toLowerCase(), Number(row.launched_at), pool]);
  }
  if ((await client.getBlock({ blockNumber: start })).hash !== anchor.hash)
    throw new Error("Recording anchor changed during bootstrap");
  await store.transaction(async tx => {
    if ((await tx.query("SELECT * FROM checkpoints WHERE name='coverage-start'")).rows.length) return;
    if ((await tx.query("SELECT id FROM agents WHERE status='active' LIMIT 1")).rows.length ||
        (await tx.query("SELECT id FROM transactions WHERE status IN ('signing','signed','submitted') LIMIT 1")).rows.length)
      throw new Error("Agent state changed during recording bootstrap");
    for (const values of verified)
      await tx.query("INSERT INTO markets(token,curve,launched_at,pool_id,supported) VALUES($1,$2,$3,$4,true) ON CONFLICT DO NOTHING", values);
    await tx.query("INSERT INTO checkpoints(name,block_number,block_hash) VALUES('coverage-start',$1,$2)", [start.toString(),anchor.hash]);
  });
}
