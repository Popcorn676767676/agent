import { ELYSIUM_CHAIN_ID, walletSessionKey } from "../shared/network";
import { randomBytes, createHash } from "node:crypto";
import { getAddress, verifyMessage, type Hex } from "viem";
import type { DB } from "./db";
export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export const token = () => randomBytes(32).toString("hex");
export function authMessage(
  address: string,
  nonce: string,
  origin: string,
  now: Date,
) {
  return `${new URL(origin).host} wants you to sign in with your Ethereum account:\n${getAddress(address)}\n\nSign in to Runloom. This signature does not authorize trades or spending.\n\nURI: ${origin}\nVersion: 1\nChain ID: ${ELYSIUM_CHAIN_ID}\nNonce: ${nonce}\nIssued At: ${now.toISOString()}\nExpiration Time: ${new Date(now.getTime() + 300000).toISOString()}`;
}
export async function challenge(db: DB, address: string, origin: string) {
  const nonce = token();
  const message = authMessage(address, nonce, origin, new Date());
  await db.query(
    "INSERT INTO auth_nonces(nonce,address,message,expires_at) VALUES($1,$2,$3,$4)",
    [nonce, address.toLowerCase(), message, new Date(Date.now() + 300000)],
  );
  return { nonce, message };
}
export async function authenticate(db: DB, nonce: string, signature: Hex) {
  // Atomic consume prevents two simultaneous signature replays. Failed signatures also consume the nonce.
  const { rows } = await db.query(
    "UPDATE auth_nonces SET used=true WHERE nonce=$1 AND used=false AND expires_at>now() RETURNING address,message",
    [nonce],
  );
  if (
    !rows[0] ||
    !rows[0].message.includes(`\nChain ID: ${ELYSIUM_CHAIN_ID}\n`) ||
    !(await verifyMessage({
      address: rows[0].address,
      message: rows[0].message,
      signature,
    }))
  )
    throw new Error("Signature rejected, expired or already used");
  const id = token(),
    csrf = token();
  await db.query(
    "INSERT INTO sessions(id,owner,csrf,expires_at) VALUES($1,$2,$3,$4)",
    [hash(walletSessionKey(id)), rows[0].address, csrf, new Date(Date.now() + 86400000)],
  );
  return { id, csrf, owner: rows[0].address };
}
