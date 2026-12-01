import { randomUUID } from "node:crypto";
import {
  decodeFunctionData,
  encodeFunctionData,
  recoverMessageAddress,
  toHex,
  type Address,
} from "viem";
import type { Agent } from "../shared/config";
import {
  AGENT_ENTRY_POINT,
  operationCost,
  operationHash,
  operationSchema,
  entryPointAbi,
  decodedOperation,
  type AgentOperation,
} from "../shared/self-funded";
import { bundlerRpc, bundlerFees, BundlerFailure } from "./agent-bundler";
import { type DB, json } from "./db";
import { rpcClient, walletAbi, loadManifest } from "./pons";
import { safeSignerUrl } from "./launch-checks";
import { toPackedUserOperation } from "viem/account-abstraction";
import walletArtifact from "../config/self-funded-wallet.json";

function validationCall(operation: AgentOperation, deposit: bigint, chainId?: number) {
  const cost = operationCost(operation);
  return {
    account: AGENT_ENTRY_POINT,
    to: operation.sender as Address,
    data: encodeFunctionData({
      abi: walletArtifact.abi,
      functionName: "validateUserOp",
      args: [
        toPackedUserOperation(decodedOperation(operation)),
        operationHash(operation, chainId),
        cost > deposit ? cost - deposit : 0n,
      ],
    }),
  };
}

// Nonzero, invalid ECDSA signature accepted for bundler gas estimation only.
const stub = `0x${"11".repeat(32)}${"22".repeat(32)}1b`;
export async function prepareAgentOperation(
  agent: Agent,
  data: string,
): Promise<AgentOperation> {
  const c = rpcClient();
  const chainId = (await loadManifest())?.chainId;
  const nonce = await c.readContract({
    address: AGENT_ENTRY_POINT,
    abi: entryPointAbi,
    functionName: "getNonce",
    args: [agent.wallet as Address, 0n],
  });
  const fees = await bundlerFees();
  const operation = operationSchema.parse({
    sender: agent.wallet,
    nonce: toHex(nonce),
    callData: data,
    callGasLimit: "0x0",
    verificationGasLimit: "0x0",
    preVerificationGas: "0x0",
    maxFeePerGas: toHex(fees.maxFeePerGas),
    maxPriorityFeePerGas: toHex(fees.maxPriorityFeePerGas),
    signature: stub,
  });
  const preliminary = await bundlerRpc("eth_estimateUserOperationGas", [
    { ...operation, maxFeePerGas: "0x0", maxPriorityFeePerGas: "0x0" },
    AGENT_ENTRY_POINT,
  ]);
  // First pass discovers limits without fee-based budget reverts during the
  // provider's search. The paid second pass exercises storage writes and prefund.
  for (const key of [
    "callGasLimit",
    "verificationGasLimit",
    "preVerificationGas",
  ] as const) {
    if (
      typeof preliminary?.[key] !== "string" ||
      !/^0x[0-9a-f]+$/i.test(preliminary[key])
    )
      throw new Error("Invalid gas estimate");
    operation[key] = toHex(
      (BigInt(preliminary[key]) * 120n + 99n) / 100n +
        (key === "verificationGasLimit" ? 100000n : 0n),
    );
  }
  if (operationCost(operation) > BigInt(agent.config.maxGasWei))
    throw new Error("Simulated gas exceeds the configured maximum");
  let deposit = 0n;
  {
    deposit = await c.readContract({
      address: AGENT_ENTRY_POINT,
      abi: entryPointAbi,
      functionName: "balanceOf",
      args: [agent.wallet as Address],
    });
    // Measure actual paid validation/storage/prefund, rather than adding the
    // fixed first-use allowance to every trade. Keep intrinsic gas in this
    // estimate as conservative headroom; never infer it from a zero-fee run.
    const measured = await c.estimateGas(validationCall(operation, deposit, chainId));
    if (measured <= 0n) throw new Error("Invalid validation gas estimate");
    operation.verificationGasLimit = toHex((measured * 120n + 99n) / 100n);
    if (operationCost(operation) > BigInt(agent.config.maxGasWei))
      throw new Error("Simulated gas exceeds the configured maximum");
  }
  const estimated = await bundlerRpc("eth_estimateUserOperationGas", [
    { ...operation, preVerificationGas: "0x0" },
    AGENT_ENTRY_POINT,
  ]);
  for (const key of [
    "callGasLimit",
    "verificationGasLimit",
    "preVerificationGas",
  ] as const) {
    if (
      typeof estimated?.[key] !== "string" ||
      !/^0x[0-9a-f]+$/i.test(estimated[key])
    )
      throw new Error("Invalid gas estimate");
    // Rundler preserves supplied nonzero execution limits: they already include
    // our headroom. Adding it again compounds the maximum prefund. PVG alone
    // is recalculated at paid fees (zero above requests a fresh estimate).
    const value = BigInt(estimated[key]);
    operation[key] = toHex(
      key === "preVerificationGas"
        ? (value * 120n + 99n) / 100n
        : value > BigInt(operation[key])
          ? value
          : BigInt(operation[key]),
    );
  }
  if (operationCost(operation) > BigInt(agent.config.maxGasWei))
    throw new Error("Simulated gas exceeds the configured maximum");
  {
    // Recheck with final limits and actual fees: lower prefund can select a
    // different path when the existing EntryPoint deposit covers the sale.
    await c.call({
      ...validationCall(operation, deposit, chainId),
      gas: BigInt(operation.verificationGasLimit),
    });
  }
  return operation;
}
export async function submitAgentOperation(
  db: DB,
  agent: Agent,
  call: any,
  metadata: any,
  lease: string,
  prepared?: AgentOperation,
  requestSigner = fetch,
) {
  const operation = prepared || (await prepareAgentOperation(agent, call.data));
  if (
    operation.sender.toLowerCase() !== agent.wallet!.toLowerCase() ||
    operation.callData !== call.data ||
    operationCost(operation) > BigInt(agent.config.maxGasWei)
  )
    throw new Error("Prepared operation differs from the approved trade");
  const id = randomUUID();
  const key = `${agent.id}:${agent.version}:${id}:${metadata.nonce}`;
  await db.transaction(async (tx) => {
    const current = (
      await tx.query(
        "SELECT a.status,a.version,j.lease_owner,j.lease_until FROM agents a JOIN jobs j ON j.agent_id=a.id WHERE a.id=$1 FOR UPDATE OF a,j",
        [agent.id],
      )
    ).rows[0];
    if (
      current?.status !== "active" ||
      current.version !== agent.version ||
      current.lease_owner !== lease ||
      new Date(current.lease_until).getTime() < Date.now()
    )
      throw new Error("Agent permission or worker lease changed");
    if (await hasPendingAgentOperation(tx, agent.id))
      throw new AgentOperationPending();
    await tx.query(
      "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES($1,$2,$3,$4,$5,$6,'signing',$7)",
      [
        id,
        agent.id,
        agent.version,
        key,
        metadata.token,
        metadata.buy ? "buy" : "sell",
        json({ ...metadata, ...call, selfFunded: true, operation }),
      ],
    );
  });
  if (!safeSignerUrl(process.env.SIGNER_URL, process.env.SIGNER_TRANSPORT))
    throw new Error("Unsafe signer transport");
  let response;
  try {
    response = await requestSigner(`${process.env.SIGNER_URL}/v1/sign-user-operation`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${process.env.SIGNER_AUTH_TOKEN}`,
        "idempotency-key": key,
      },
      body: json({ agentId: agent.id, operation }),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
  } catch {
    throw new AgentOperationPending();
  }
  if (!response.ok) {
    // HTTP errors alone never prove that signing did not commit. Only the
    // signer's durable terminal record releases this operation.
    const rejected = (await db.query(
      "SELECT status,error FROM transactions WHERE id=$1", [id],
    )).rows[0];
    const pending = new AgentOperationPending();
    if (rejected?.status === "rejected")
      pending.message = "Unsigned trade rejected; refreshing quote and gas on the next cycle";
    throw pending;
  }
  // Read only the committed record; an HTTP timeout cannot cause another signature.
  await recoverAgentOperations(db);
}

export class AgentOperationPending extends Error {
  constructor() {
    super("Waiting for the previous agent operation to be reconciled");
  }
}
export async function hasPendingAgentOperation(db: DB, id: string) {
  return (
    (
      await db.query(
        "SELECT id FROM transactions WHERE agent_id=$1 AND status IN ('signing','signed','submitted','reorg_review','replaced_review') LIMIT 1",
        [id],
      )
    ).rows.length > 0
  );
}

// Proof uses the same 12-confirmation policy as receipt reconciliation. Absence
// from the bundler alone is NEVER proof: even reverted inclusions consume the
// EntryPoint nonce. Both nonce reads are pinned to a post-deadline block whose
// hash is checked again before releasing the durable operation lock.
export async function expiredOperationProof(operation: AgentOperation) {
  const decoded = decodeFunctionData({
    abi: walletAbi,
    data: operation.callData as `0x${string}`,
  });
  if (decoded.functionName !== "trade")
    throw new Error("Invalid stored operation");
  const c = rpcClient();
  const head = await c.getBlockNumber({ cacheTime: 0 });
  if (head < 12n) return null;
  const blockNumber = head - 12n;
  const block = await c.getBlock({ blockNumber });
  if (!block.hash || block.timestamp <= decoded.args[4]) return null;
  const entryPointNonce = await c.readContract({
    address: AGENT_ENTRY_POINT,
    abi: entryPointAbi,
    functionName: "getNonce",
    args: [operation.sender as Address, BigInt(operation.nonce) >> 64n],
    blockNumber,
  });
  const walletNonce = await c.readContract({
    address: operation.sender as Address,
    abi: walletAbi,
    functionName: "nonce",
    blockNumber,
  });
  if (
    entryPointNonce !== BigInt(operation.nonce) ||
    walletNonce !== decoded.args[5]
  )
    return null;
  if ((await c.getBlock({ blockNumber })).hash !== block.hash) return null;
  return {
    blockNumber: blockNumber.toString(),
    blockHash: block.hash,
    timestamp: block.timestamp.toString(),
    entryPointNonce: entryPointNonce.toString(),
    walletNonce: walletNonce.toString(),
  };
}

// Only the legacy pending-operation error can resume after resolution. Called
// after full readiness checks; owner pauses, edits and all other errors survive.
export async function resumeResolvedAgentOperations(db: DB) {
  if (process.env.LIVE_TRADING_ENABLED !== "true") return;
  const agents = (
    await db.query(
      "SELECT id FROM agents WHERE status='error' AND error='Previous agent operation is unresolved'",
    )
  ).rows;
  for (const agent of agents) {
    await db.transaction(async (tx) => {
      const current = (
        await tx.query("SELECT * FROM agents WHERE id=$1 FOR UPDATE", [
          agent.id,
        ])
      ).rows[0];
      const last = (
        await tx.query(
          "SELECT * FROM transactions WHERE agent_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
          [agent.id],
        )
      ).rows[0];
      if (await hasPendingAgentOperation(tx, agent.id)) return;
      if (
        current?.status !== "error" ||
        current.error !== "Previous agent operation is unresolved" ||
        !last?.intent.selfFunded ||
        last.version !== current.version ||
        !["expired", "confirmed"].includes(last.status)
      )
        return;
      await tx.query(
        "UPDATE agents SET status='active',error=NULL,updated_at=now() WHERE id=$1 AND version=$2 AND status='error' AND error='Previous agent operation is unresolved'",
        [agent.id, current.version],
      );
    });
  }
}
export async function recoverAgentOperations(db: DB) {
  const manifest = await loadManifest();
  if (!manifest) return;
  const rows = (
    await db.query(
      "SELECT t.*,a.status AS agent_status,a.version AS agent_version FROM transactions t JOIN agents a ON a.id=t.agent_id WHERE t.status IN ('signing','signed','submitted','reorg_review')",
    )
  ).rows;
  for (const t of rows) {
    if (!t.intent.selfFunded) continue;
    const original = operationSchema.parse(t.intent.operation);
    const expectedHash = operationHash(original, manifest.chainId);
    const decoded = decodeFunctionData({
      abi: walletAbi,
      data: original.callData as `0x${string}`,
    });
    if (decoded.functionName !== "trade")
      throw new Error("Invalid stored operation");
    if (t.status === "signing") {
      const saved = (
        await db.query(
          "SELECT * FROM signer_requests WHERE idempotency_key=$1",
          [t.idempotency_key],
        )
      ).rows[0];
      if (!saved) {
        if (decoded.args[4] < BigInt(Math.floor(Date.now() / 1000)))
          await db.transaction(async (tx) => {
            const signed = (
              await tx.query(
                "SELECT hash FROM signer_requests WHERE idempotency_key=$1",
                [t.idempotency_key],
              )
            ).rows[0];
            if (!signed)
              await tx.query(
                "UPDATE transactions SET status='expired',error='Unsigned agent operation expired' WHERE id=$1 AND status='signing'",
                [t.id],
              );
          });
        continue;
      }
      const signed = operationSchema.parse(JSON.parse(saved.raw_tx));
      if (
        operationHash(signed, manifest.chainId) !== expectedHash ||
        saved.hash !== expectedHash ||
        (
          await recoverMessageAddress({
            message: { raw: expectedHash },
            signature: signed.signature as `0x${string}`,
          })
        ).toLowerCase() !== manifest.operator.toLowerCase()
      )
        throw new Error("Recovered signature violates the agent request");
      t.raw_tx = json(signed);
      t.status = "signed";
      await db.query(
        "UPDATE transactions SET status='signed',hash=$1,raw_tx=$2 WHERE id=$3",
        [expectedHash, t.raw_tx, t.id],
      );
    }
    // Persisted inclusion evidence goes through independent chain reconciliation.
    if (t.intent.transactionHash) {
      await db.query(
        "UPDATE transactions SET status='submitted' WHERE id=$1 AND status IN ('signed','reorg_review')",
        [t.id],
      );
      continue;
    }
    let found;
    try {
      found = await bundlerRpc("eth_getUserOperationReceipt", [expectedHash]);
    } catch (error) {
      await db.query(
        "UPDATE transactions SET error=$1 WHERE id=$2 AND status IN ('signed','submitted','reorg_review')",
        [
          error instanceof BundlerFailure
            ? error.message
            : "Operation receipt lookup unavailable; checking again on the next cycle",
          t.id,
        ],
      );
      continue;
    }
    if (found) {
      // The chain receipt and EntryPoint event are independently checked by reconcile.
      const hash = found.receipt?.transactionHash;
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash || ""))
        throw new Error("Invalid operation receipt");
      await db.query(
        "UPDATE transactions SET intent=$1,status='submitted',error=NULL,updated_at=now() WHERE id=$2 AND status IN ('signed','submitted','reorg_review')",
        [json({ ...t.intent, transactionHash: hash }), t.id],
      );
      continue;
    }
    if (decoded.args[4] < BigInt(Math.floor(Date.now() / 1000))) {
      let proof;
      try {
        proof = await expiredOperationProof(original);
      } catch {
        // A failed or throttled chain read must not release this operation or
        // prevent unrelated accounts from being reconciled on this cycle.
        await db.query(
          "UPDATE transactions SET error=$1 WHERE id=$2 AND status IN ('signed','submitted','reorg_review')",
          [
            "Confirmed chain verification unavailable; operation remains locked until the next check",
            t.id,
          ],
        );
        continue;
      }
      await db.transaction(async (tx) => {
        const current = (
          await tx.query("SELECT * FROM transactions WHERE id=$1 FOR UPDATE", [
            t.id,
          ])
        ).rows[0];
        if (
          !current ||
          !["signed", "submitted", "reorg_review"].includes(current.status) ||
          current.intent.transactionHash ||
          current.receipt
        )
          return;
        await tx.query(
          "UPDATE transactions SET status=$1,intent=$2,error=$3,updated_at=now() WHERE id=$4",
          [
            proof ? "expired" : "reorg_review",
            json(
              proof
                ? {
                    ...current.intent,
                    expiryProof: proof,
                    lastSubmissionError:
                      current.intent.lastSubmissionError || current.error,
                  }
                : current.intent,
            ),
            proof
              ? "Operation expired without inclusion; confirmed chain nonces are unchanged"
              : "Operation expired; waiting for confirmed chain evidence before releasing it",
            t.id,
          ],
        );
      });
      continue;
    }
    if (
      t.status === "signed" &&
      !t.intent.bundlerAcknowledgedAt &&
      t.agent_status === "active" &&
      t.agent_version === t.version &&
      process.env.LIVE_TRADING_ENABLED === "true"
    ) {
      const signed = operationSchema.parse(JSON.parse(t.raw_tx));
      try {
        const hash = await bundlerRpc("eth_sendUserOperation", [
          signed,
          AGENT_ENTRY_POINT,
        ]);
        if (hash !== expectedHash) throw new Error("Unexpected operation hash");
        await db.query(
          "UPDATE transactions SET intent=$1,error=NULL WHERE id=$2 AND status='signed'",
          [
            json({
              ...t.intent,
              bundlerAcknowledgedAt: new Date().toISOString(),
            }),
            t.id,
          ],
        );
      } catch (error) {
        // Insufficient funds or a rejected operation for one sender must not
        // stop scheduling other agents. Keep exact bytes for safe reconciliation.
        const message =
          error instanceof BundlerFailure
            ? error.message
            : "Agent operation has not been acknowledged; checking the same operation before retrying";
        const known = error instanceof BundlerFailure && error.alreadyKnown;
        await db.query(
          "UPDATE transactions SET error=$1,intent=$2 WHERE id=$3",
          [
            known ? null : message,
            json({
              ...t.intent,
              ...(known
                ? { bundlerAcknowledgedAt: new Date().toISOString() }
                : {
                    firstSubmissionError:
                      t.intent.firstSubmissionError || message,
                    lastSubmissionError: message,
                  }),
            }),
            t.id,
          ],
        );
      }
      // Keep status signed until inclusion is found: safe retries use identical
      // bytes, hash and nonce; never another signature or another agent's funds.
    }
  }
}
