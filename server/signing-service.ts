import { lifecycleVerified } from "../shared/verification-policy";
import "./environment";
import Fastify from "fastify";
import { timingSafeEqual } from "node:crypto";
import { operatorAccount } from "./operator-key";
import { type Address, type Hex } from "viem";
import { openDb, migrate, type DB } from "./db";
import { loadManifest, rpcClient, PonsAdapter } from "./pons";
import { SIMULATION_REJECTED } from "./gas-budget";
import { registerSelfFundedSigning } from "./self-funded-signing";
export async function signerApp(
  db: DB,
  sign: (request: any) => Promise<Hex>,
  operator: Address | null,
  secret: string,
  signUserOperation?: (hash: Hex) => Promise<Hex>,
) {
  if (secret.length < 32)
    throw new Error("Signer service token must have at least 32 characters");
  const app = Fastify({ logger: false, bodyLimit: 8192 });
  app.addHook("preHandler", async (req, reply) => {
    const provided = Buffer.from(req.headers.authorization || "");
    const wanted = Buffer.from(`Bearer ${secret}`);
    if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted))
      return reply.code(401).send({ error: "Unauthorized" });
  });
  const policyErrors = new Set([
    SIMULATION_REJECTED,
    "Agent policy mismatch",
    "No matching durable execution intent",
    "Only exact registered trades are permitted",
    "Review or operator mismatch",
    "On-chain policy rejected",
    "Gas limit exceeded",
    "Operator nonce changed",
    "Agent or execution intent changed during verification",
    "Trade deadline expired",
    "Concurrent database update; retry with current state",
  ]);
  app.setErrorHandler(async (err, _req, reply) => {
    const reason =
      err instanceof Error && policyErrors.has(err.message)
        ? err.message
        : "Signing validation or RPC failed";
    await db
      .query(
        "INSERT INTO heartbeats(service,ok,message) VALUES('signer-request',false,$1) ON CONFLICT(service) DO UPDATE SET ok=false,message=excluded.message,updated_at=now()",
        [reason],
      )
      .catch(() => {});
    return reply.code(400).send({
      error: "Signing policy rejected this request; inspect persisted intent",
      reason,
    });
  });
  app.get("/v1/health", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      await db.query("SELECT 1");
      return {
        chainId: (await loadManifest())?.chainId ?? 4663,
        operator,
        selfFundedSigning: Boolean(signUserOperation),
        signingEnabled: Boolean(
          operator && process.env.LIVE_TRADING_ENABLED === "true",
        ),
      };
    } catch {
      return reply.code(503).send({ error: "Signer database unavailable" });
    }
  });
  registerSelfFundedSigning(app, db, operator, signUserOperation);
  app.post("/v1/sign", async (req) => {
    // Legacy raw transactions would spend the shared operator's ETH.
    throw new Error(
      "Shared gas execution has been disabled; use a self-funded agent",
    );
  });
  app.get("/v1/requests/:key", async (req) => {
    const { key } = req.params as { key: string };
    const r = (
      await db.query(
        "SELECT raw_tx,hash FROM signer_requests WHERE idempotency_key=$1",
        [key],
      )
    ).rows[0];
    return r
      ? { rawTransaction: r.raw_tx, hash: r.hash }
      : { status: "not_signed" };
  });
  return app;
}
if (/signing-service\.(ts|mjs)$/.test(process.argv[1] || "")) {
  if (
    (!process.env.DATABASE_URL && process.env.DB_BACKEND !== "d1") ||
    !process.env.SIGNER_AUTH_TOKEN
  )
    throw new Error(
      "Signer requires durable storage and an authentication secret",
    );
  const manifest = await loadManifest();
  const account = await operatorAccount(process.env, manifest?.operator);
  if (account) {
    if (
      !manifest?.reviewed ||
      !manifest.sourceReviewId.trim() ||
      !lifecycleVerified(manifest)
    )
      throw new Error("Live signer requires completed deployment verification");
    await new PonsAdapter(rpcClient()).verify(manifest);
  }
  const db = await openDb();
  await migrate(db);
  const app = await signerApp(
    db,
    async () => {
      throw new Error("Shared-gas transaction signing is disabled");
    },
    account?.address || null,
    process.env.SIGNER_AUTH_TOKEN,
    account
      ? (hash) => account.signMessage({ message: { raw: hash } })
      : undefined,
  );
  await app.listen({
    host: process.env.SIGNER_HOST || "127.0.0.1",
    port: Number(process.env.SIGNER_PORT || 3002),
  });
  console.log(
    "Restricted signer started. Inspect authenticated health for key availability; no broadcast endpoint is exposed.",
  );
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await app.close();
      await db.close();
      process.exit(0);
    });
}
