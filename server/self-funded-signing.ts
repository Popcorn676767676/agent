import type { FastifyInstance } from "fastify";
import {
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  toHex,
  type Hex,
} from "viem";
import { toPackedUserOperation } from "viem/account-abstraction";
import { z } from "zod";
import type { DB } from "./db";
import { json } from "./db";
import { configHash } from "./config-hash";
import { rpcClient, loadManifest, PonsAdapter, walletAbi } from "./pons";
import { requireSelfFundedReview, autoWalletMode } from "./auto-wallet";
import {
  AGENT_ENTRY_POINT,
  operationSchema,
  operationCost,
  operationHash,
  decodedOperation,
  entryPointAbi,
  selfFundedAbi,
} from "../shared/self-funded";
import artifact from "../config/self-funded-wallet.json";
import { lifecycleVerified } from "../shared/verification-policy";

// Same agent lock and serializable D1 transaction as signature commitment.
// A terminal intent prevents a delayed concurrent request from signing it.
export async function rejectUnsignedTrade(
  db: DB,
  agentId: string,
  key: string,
) {
  return db.transaction(async (tx) => {
    await tx.query("SELECT * FROM agents WHERE id=$1 FOR UPDATE", [agentId]);
    const saved = (
      await tx.query(
        "SELECT hash FROM signer_requests WHERE idempotency_key=$1",
        [key],
      )
    ).rows[0];
    if (saved) return false;
    await tx.query(
      "UPDATE transactions SET status='rejected',error=$3,updated_at=now() WHERE idempotency_key=$1 AND agent_id=$2 AND status='signing'",
      [key, agentId, "Pre-sign trade simulation failed; fresh quote required"],
    );
    return true;
  });
}

export function registerSelfFundedSigning(
  app: FastifyInstance,
  db: DB,
  operator: string | null,
  signHash?: (hash: Hex) => Promise<Hex>,
) {
  app.post("/v1/sign-user-operation", async (req, reply) => {
    try {
      return await signSelfFundedOperation(
        db,
        {
          operator,
          signHash,
          enabled: process.env.LIVE_TRADING_ENABLED === "true",
        },
        req.body,
        req.headers["idempotency-key"],
      );
    } catch (error) {
      if (error instanceof UnsignedTradeSimulationRejected)
        return reply.code(409).send({ error: error.message });
      throw error;
    }
  });
}

export class UnsignedTradeSimulationRejected extends Error {
  constructor() {
    super("Unsigned trade simulation rejected; refresh quote");
  }
}

export async function signSelfFundedOperation(
  db: DB,
  {
    operator,
    signHash,
    enabled,
    manifest: getManifest = loadManifest,
    client: getClient = rpcClient,
  }: {
    operator: string | null;
    signHash?: (hash: Hex) => Promise<Hex>;
    enabled: boolean;
    manifest?: typeof loadManifest;
    client?: typeof rpcClient;
  },
  body: unknown,
  idempotencyKey: unknown,
) {
  if (!signHash || !operator || !enabled) throw new Error("Disabled");
  const { agentId, operation } = z
    .object({ agentId: z.string().uuid(), operation: operationSchema })
    .strict()
    .parse(body);
  const key = z.string().min(10).max(200).parse(idempotencyKey);
  const digest = keccak256(toHex(json({ agentId, operation })));
  const saved = (
    await db.query("SELECT * FROM signer_requests WHERE idempotency_key=$1", [
      key,
    ])
  ).rows[0];
  if (saved) {
    if (saved.digest !== digest) throw new Error("Idempotency collision");
    return { operation: JSON.parse(saved.raw_tx), hash: saved.hash };
  }
  const agent = (await db.query("SELECT * FROM agents WHERE id=$1", [agentId]))
    .rows[0];
  const intent = (
    await db.query(
      "SELECT * FROM transactions WHERE idempotency_key=$1 AND agent_id=$2 AND status='signing'",
      [key, agentId],
    )
  ).rows[0];
  if (
    !agent ||
    agent.status !== "active" ||
    agent.wallet?.toLowerCase() !== operation.sender.toLowerCase() ||
    !intent?.intent.selfFunded ||
    json(intent.intent.operation) !== json(operation)
  )
    throw new Error("Agent policy mismatch");
  const call = decodeFunctionData({
    abi: walletAbi,
    data: operation.callData as Hex,
  });
  if (
    call.functionName !== "trade" ||
    call.args[6] !== configHash(agent.config) ||
    call.args[4] <= BigInt(Math.floor(Date.now() / 1000)) ||
    !key.endsWith(`:${call.args[5]}`)
  )
    throw new Error("Only exact registered trades are permitted");
  if (operationCost(operation) > BigInt(agent.config.maxGasWei))
    throw new Error("Gas limit exceeded");
  const manifest = await getManifest();
  if (
    !manifest?.reviewed ||
    !manifest.sourceReviewId?.trim() ||
    !lifecycleVerified(manifest) ||
    manifest.operator.toLowerCase() !== operator.toLowerCase()
  )
    throw new Error("Review or operator mismatch");
  requireSelfFundedReview(manifest);
  const client = getClient();
  await new PonsAdapter(client).verify(manifest);
  if ((await autoWalletMode(client, agent.wallet)).version !== 4)
    throw new Error("On-chain policy rejected");
  const [owner, op, hash, paused, expiry] = await Promise.all(
    ["owner", "operator", "configHash", "paused", "expiry"].map(
      (functionName) =>
        client.readContract({
          address: agent.wallet,
          abi: walletAbi,
          functionName,
        } as any),
    ),
  );
  const ep = await client.readContract({
    address: agent.wallet,
    abi: selfFundedAbi,
    functionName: "entryPoint",
  });
  const nonce = await client.readContract({
    address: AGENT_ENTRY_POINT,
    abi: entryPointAbi,
    functionName: "getNonce",
    args: [agent.wallet, 0n],
  });
  const gasDeposit = await client.readContract({
    address: AGENT_ENTRY_POINT,
    abi: entryPointAbi,
    functionName: "balanceOf",
    args: [agent.wallet],
  });
  const maximumCost = operationCost(operation);
  const missingFunds = maximumCost > gasDeposit ? maximumCost - gasDeposit : 0n;
  const reserve =
    (BigInt(agent.config.budgetWei) * BigInt(agent.config.reserveBps)) / 10000n;
  const balance = await client.getBalance({ address: agent.wallet });
  if (balance < missingFunds + reserve + (call.args[1] ? call.args[2] : 0n))
    throw new Error(
      "Agent balance cannot cover this trade, gas and protected reserve",
    );
  if (
    String(owner).toLowerCase() !== agent.owner.toLowerCase() ||
    String(op).toLowerCase() !== operator.toLowerCase() ||
    hash !== configHash(agent.config) ||
    paused ||
    BigInt(expiry as any) <= BigInt(Math.floor(Date.now() / 1000)) ||
    ep.toLowerCase() !== AGENT_ENTRY_POINT.toLowerCase() ||
    nonce !== BigInt(operation.nonce)
  )
    throw new Error("On-chain policy rejected");
  try {
    await client.call({
      account: AGENT_ENTRY_POINT,
      to: agent.wallet,
      data: operation.callData as Hex,
      gas: BigInt(operation.callGasLimit),
    });
  } catch (error) {
    if (await rejectUnsignedTrade(db, agentId, key))
      throw new UnsignedTradeSimulationRejected();
    // A concurrent signature won the commit race. Recover its exact bytes.
    throw error;
  }
  const hashToSign = operationHash(operation, manifest.chainId);
  let signed: typeof operation | undefined;
  return db.transaction(async (tx) => {
    const current = (
      await tx.query("SELECT * FROM agents WHERE id=$1 FOR UPDATE", [agentId])
    ).rows[0];
    const pending = (
      await tx.query(
        "SELECT * FROM transactions WHERE idempotency_key=$1 AND agent_id=$2 AND status='signing'",
        [key, agentId],
      )
    ).rows[0];
    const existing = (
      await tx.query("SELECT * FROM signer_requests WHERE idempotency_key=$1", [
        key,
      ])
    ).rows[0];
    if (existing) {
      if (existing.digest !== digest) throw new Error("Idempotency collision");
      return { operation: JSON.parse(existing.raw_tx), hash: existing.hash };
    }
    if (
      current?.status !== "active" ||
      current.wallet !== agent.wallet ||
      current.owner !== agent.owner ||
      configHash(current.config) !== call.args[6] ||
      pending?.id !== intent.id ||
      json(pending.intent.operation) !== json(operation) ||
      call.args[4] <= BigInt(Math.floor(Date.now() / 1000))
    )
      throw new Error("Agent or execution intent changed during verification");
    signed ??= { ...operation, signature: await signHash(hashToSign) };
    // Signature never leaves the service before both contract validation and
    // the durable, idempotent record commit. No ETH transaction is signed.
    const validation = await client.call({
      account: AGENT_ENTRY_POINT,
      to: agent.wallet,
      gas: BigInt(operation.verificationGasLimit),
      data: encodeFunctionData({
        abi: artifact.abi,
        functionName: "validateUserOp",
        args: [
          toPackedUserOperation(decodedOperation(signed)),
          hashToSign,
          missingFunds,
        ],
      }),
    });
    if (
      !validation.data ||
      (BigInt(validation.data) & ((1n << 160n) - 1n)) !== 0n
    )
      throw new Error("On-chain policy rejected");
    await tx.query(
      "INSERT INTO signer_requests(idempotency_key,digest,raw_tx,hash) VALUES($1,$2,$3,$4)",
      [key, digest, json(signed), hashToSign],
    );
    return { operation: signed, hash: hashToSign };
  });
}
