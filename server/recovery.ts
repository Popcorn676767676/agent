import {
  decodeFunctionData,
  parseTransaction,
  keccak256,
  recoverTransactionAddress,
  type Hex,
} from "viem";
import { type DB } from "./db";
import { PonsAdapter, loadManifest, walletAbi } from "./pons";
import { safeSignerUrl } from "./launch-checks";
export function classifyPending(
  nonce: number,
  chainNonce: number,
  now: number,
  deadline: number,
) {
  return chainNonce > nonce
    ? "replaced_review"
    : now > deadline
      ? "expired"
      : "pending";
}
export async function recoverUncertain(db: DB, adapter: PonsAdapter, requestSigner = fetch) {
  if (process.env.LIVE_TRADING_ENABLED !== "true") return;
  const m = await loadManifest();
  if (!m) return;
  for (const t of (
    await db.query(
      "SELECT t.*,a.status AS agent_status,a.version AS agent_version FROM transactions t JOIN agents a ON a.id=t.agent_id WHERE t.status IN ('signing','signed','submitted')",
    )
  ).rows) {
    if (t.intent.selfFunded) continue;
    if (t.status === "signing") {
      if (
        !safeSignerUrl(process.env.SIGNER_URL, process.env.SIGNER_TRANSPORT) ||
        (process.env.SIGNER_AUTH_TOKEN?.length || 0) < 32
      )
        throw new Error("Restricted recovery signer is not configured");
      const response = await requestSigner(
        `${process.env.SIGNER_URL}/v1/requests/${encodeURIComponent(t.idempotency_key)}`,
        {
          headers: { Authorization: `Bearer ${process.env.SIGNER_AUTH_TOKEN}` },
          signal: AbortSignal.timeout(10000),
          redirect: "error",
        },
      );
      if (!response.ok) continue;
      const result = (await response.json()) as {
        rawTransaction?: Hex;
        status?: string;
      };
      if (result.status === "not_signed" && !result.rawTransaction) {
        const call = decodeFunctionData({
          abi: walletAbi,
          data: t.intent.data,
        });
        if (call.functionName !== "trade")
          throw new Error("Invalid stored intent");
        if (BigInt(Math.floor(Date.now() / 1000)) > call.args[4]) {
          // The signer revalidates this intent and deadline in its final commit.
          // An overlapping signature commit wins or conflicts atomically; an
          // absent HTTP response alone is never sufficient to release the lock.
          await db.transaction(async (tx) => {
            const signed = (
              await tx.query(
                "SELECT hash FROM signer_requests WHERE idempotency_key=$1",
                [t.idempotency_key],
              )
            ).rows[0];
            if (signed) return;
            await tx.query(
              "UPDATE transactions SET status='expired',error=$1,updated_at=now() WHERE id=$2 AND status='signing'",
              [
                "Unsigned request expired; no transaction was released by signer",
                t.id,
              ],
            );
          });
        }
        continue;
      }
      if (!result.rawTransaction) continue;
      const parsed = parseTransaction(result.rawTransaction as any);
      const sender = await recoverTransactionAddress({
        serializedTransaction: result.rawTransaction as any,
      });
      if (
        parsed.chainId !== m.chainId ||
        parsed.to?.toLowerCase() !== t.intent.to.toLowerCase() ||
        parsed.data !== t.intent.data ||
        sender.toLowerCase() !== m.operator.toLowerCase() ||
        (parsed.value || 0n) !== 0n ||
        !parsed.gas ||
        !parsed.maxFeePerGas ||
        parsed.gas > BigInt(t.intent.gas) ||
        parsed.maxFeePerGas > BigInt(t.intent.maxFeePerGas)
      )
        throw new Error("Recovered signer result violates persisted request");
      t.raw_tx = result.rawTransaction;
      t.hash = keccak256(result.rawTransaction);
      t.nonce = parsed.nonce;
      t.status = "signed";
      await db.query(
        "UPDATE transactions SET raw_tx=$1,hash=$2,nonce=$3,status='signed' WHERE id=$4",
        [t.raw_tx, t.hash, t.nonce, t.id],
      );
    }
    try {
      await adapter.client.getTransaction({ hash: t.hash });
      continue;
    } catch (e: any) {
      if (e.name !== "TransactionNotFoundError") throw e;
    }
    const decoded = decodeFunctionData({ abi: walletAbi, data: t.intent.data });
    if (decoded.functionName !== "trade")
      throw new Error("Invalid stored intent");
    const state = classifyPending(
      Number(t.nonce),
      await adapter.client.getTransactionCount({
        address: m.operator,
        blockTag: "latest",
      }),
      Math.floor(Date.now() / 1000),
      Number(decoded.args[4]),
    );
    if (state !== "pending") {
      await db.query("UPDATE transactions SET status=$1,error=$2 WHERE id=$3", [
        state,
        state === "expired"
          ? "Trade deadline expired without a receipt"
          : "Operator nonce consumed by a different transaction; reconcile manually",
        t.id,
      ]);
      await db.query("UPDATE agents SET status='error',error=$1 WHERE id=$2", [
        "Uncertain transaction requires review",
        t.agent_id,
      ]);
      continue;
    }
    // Legacy signed transactions remain visible for reconciliation; no new shared-gas broadcasts.
  }
}
