import { ELYSIUM_CHAIN_ID, walletSessionKey } from "../shared/network";
import Fastify from "fastify";
import { hasStudioAccess, STUDIO_ACCESS_ERROR } from "../shared/studio-access";
import { registerAdmin } from "./admin-auth";
import { earlyAccessInput } from "../shared/early-access";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  hasAgentGasDeposit,
  walletExecutionProblem,
} from "../shared/wallet-version";
import {
  isAddress,
  keccak256,
  toHex,
  encodeFunctionData,
  parseAbi,
  decodeEventLog,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { agentInput, type Agent } from "../shared/config";
import { type DB, json } from "./db";
import { challenge, authenticate, hash } from "./auth";
import { transition } from "./lifecycle";
import { montraClient, readMontraPool } from "./montra";
import { watchMarket } from "./watch-market";
import { readWalletStatus } from "./wallet-status";
import {
  autoDeployment,
  autoPolicyData,
  autoWalletMode,
  verifyAutoCreation,
  requireSelfFundedReview,
} from "./auto-wallet";
import {
  AGENT_ENTRY_POINT,
  entryPointAbi,
  selfFundedAbi,
} from "../shared/self-funded";
import { ELYSIUM_LAUNCH_OWNER } from "../shared/verification-policy";
import { readiness } from "./readiness";
import { estimateOwnerFee } from "./owner-fee";
import {
  rpcClient,
  walletAbi,
  loadManifest,
  tokenAbi,
  PonsAdapter,
} from "./pons";
import { canonical } from "../shared/canonical";
import { verifyWallet } from "./wallet-verification";
import { unrealizedQuote } from "./accounting";
import { createAgent } from "./agent-store";
import { marketStore } from "./live-markets";
const elysiumExecutionBlocker =
  "Montra execution on Elysium requires verified agent-wallet and execution contracts.";

async function elysiumReadiness(db?: DB) {
  if ((await loadManifest())?.chainId === ELYSIUM_CHAIN_ID) return readiness(db);
  return {
    ready: false,
    walletSetupReady: false,
    walletBlockers: [elysiumExecutionBlocker],
    blockers: [elysiumExecutionBlocker],
    scope: "Montra on Elysium · HYPE",
    protocolRisk: "Wallet sign-in is available. Live Montra execution is pending verification.",
    manifest: null,
  };
}
const address = z.string().refine(isAddress, "Invalid wallet address");
export const configHash = (config: unknown) =>
  keccak256(toHex(canonical(config)));
export async function createApp(
  db: DB,
  origin = process.env.APP_ORIGIN || "http://127.0.0.1:5173",
) {
  const app = Fastify({
    trustProxy:
      process.env.TRUST_PROXY === "true" ? (_address, hop) => hop === 0 : false,
    logger: {
      level: "warn",
      redact: [
        "req.headers.cookie",
        "req.headers.authorization",
        "*.signature",
        "*.password",
        "*.raw_tx",
      ],
    },
    bodyLimit: 262144,
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  app.addHook("onSend", async (_req, reply) => {
    if (_req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header("X-Frame-Options", "DENY")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
      );
  });
  app.setErrorHandler((err: any, _req, reply) => {
    const status = err.statusCode || (err instanceof z.ZodError ? 400 : 400);
    reply.code(status).send({
      error:
        err instanceof z.ZodError
          ? err.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
          : status >= 500
            ? "Service unavailable. Please retry after checking service health."
            : err.message,
    });
  });
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api")) return;
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      req.headers.origin !== origin
    )
      return reply.code(403).send({ error: "Request origin is not allowed" });
    if (req.url.startsWith("/api/admin/")) return;
    if (
      [
        "/api/health",
        "/api/livez",
        "/api/session",
        "/api/platform",
        "/api/auth/challenge",
        "/api/auth/verify",
        "/api/early-access",
      ].includes(req.url)
    )
      return;
    const id = req.cookies.runloom_session;
    if (!id)
      return reply
        .code(401)
        .send({ error: "Connect and authenticate your wallet first" });
    const s = (
      await db.query(
        "SELECT * FROM sessions WHERE id=$1 AND expires_at>now()",
        [hash(walletSessionKey(id))],
      )
    ).rows[0];
    if (!s || s.owner.startsWith("admin:"))
      return reply.code(401).send({ error: "Session expired. Sign in again" });
    if (req.url.split("?")[0] !== "/api/auth/logout" && !hasStudioAccess(s.owner))
      return reply.code(403).send({ error: STUDIO_ACCESS_ERROR, code: "STUDIO_ACCESS_REQUIRED" });
    (req as any).session = s;
    if (req.method !== "GET" && req.headers["x-csrf-token"] !== s.csrf)
      return reply.code(403).send({ error: "Invalid request token" });
  });
  registerAdmin(app, db, origin);
  app.get("/api/admin/early-access", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const row = (await db.query(
      "SELECT count(*) AS total, count(CASE WHEN status='pending' THEN 1 END) AS pending, max(created_at) AS latest FROM early_access_requests",
    )).rows[0];
    return { total: Number(row.total), pending: Number(row.pending), latest: row.latest };
  });
  app.post("/api/early-access", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    bodyLimit: 1024,
  }, async (req) => {
    const { wallet } = earlyAccessInput.parse(req.body);
    await db.query(
      "INSERT INTO early_access_requests(wallet) VALUES($1) ON CONFLICT(wallet) DO NOTHING",
      [wallet],
    );
    return { received: true };
  });
  app.get(
    "/api/livez",
    { config: { rateLimit: false } },
    async (_req, reply) => {
      try {
        await db.query("SELECT 1");
        return { status: "ok" };
      } catch {
        return reply.code(503).send({ status: "unavailable" });
      }
    },
  );
  async function owned(req: any): Promise<Agent> {
    const a = (
      await db.query<Agent>("SELECT * FROM agents WHERE id=$1 AND owner=$2", [
        req.params.id,
        req.session.owner,
      ])
    ).rows[0];
    if (!a)
      throw Object.assign(new Error("Agent not found"), { statusCode: 404 });
    return a;
  }
  app.get("/api/health", async () => {
    const r = await elysiumReadiness(db);
    return {
      status: r.ready ? "ready" : "blocked",
      storage: db.kind === "d1" ? "cloudflare-d1" : db.kind,
      blockers: r.blockers,
      walletSetupReady: r.walletSetupReady,
      walletBlockers: r.walletBlockers,
      protocolRisk: r.protocolRisk,
      scope: r.scope,
      services: (await db.query("SELECT * FROM heartbeats")).rows,
      marketDataMode: process.env.MARKET_DATA_MODE || "full-history",
    };
  });
  app.post("/api/markets/watch", async (req) => {
    const input = z.object({ token: address }).strict().parse(req.body);
    if ((await loadManifest())?.chainId === ELYSIUM_CHAIN_ID)
      return watchMarket(db, rpcClient(), input.token as Address);
    try {
      const client = montraClient();
      const head = await client.getBlockNumber();
      if (head < 12n) throw new Error("Confirmed chain head unavailable");
      return JSON.parse(json(await readMontraPool(client, input.token as Address, head - 12n)));
    } catch {
      throw Object.assign(new Error("Could not read a verified native HYPE market on Montra."), { statusCode: 503 });
    }
  });
  app.get("/api/platform", async () => {
    const { ready, manifest } = await elysiumReadiness();
    if (!manifest) return { owner: ELYSIUM_LAUNCH_OWNER, chainId: ELYSIUM_CHAIN_ID, executionEnabled: false, blocker: elysiumExecutionBlocker };
    const client = rpcClient();
    await new PonsAdapter(client).verify(manifest);
    return {
      owner: ELYSIUM_LAUNCH_OWNER,
      chainId: ELYSIUM_CHAIN_ID,
      operator: manifest.operator,
      gasPayment: "agent-deposit",
      sharedReserveRequired: false,
      executionEnabled: ready,
    };
  });
  app.get("/api/session", async (req) => {
    if (!req.cookies.runloom_session) return { owner: null, studioAccess: false };
    const s = (
      await db.query(
        "SELECT owner,csrf FROM sessions WHERE id=$1 AND expires_at>now()",
        [hash(walletSessionKey(req.cookies.runloom_session))],
      )
    ).rows[0];
    return s && !s.owner.startsWith("admin:")
      ? { ...s, studioAccess: hasStudioAccess(s.owner) }
      : { owner: null, studioAccess: false };
  });
  app.post(
    "/api/auth/challenge",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req) => {
      const input = z
        .object({ address, chainId: z.literal(ELYSIUM_CHAIN_ID) })
        .strict()
        .parse(req.body);
      return challenge(db, input.address, origin);
    },
  );
  app.post("/api/auth/verify", async (req, reply) => {
    const input = z
      .object({
        nonce: z.string().regex(/^[0-9a-f]{64}$/),
        signature: z
          .string()
          .regex(/^0x[0-9a-fA-F]+$/)
          .max(2048),
      })
      .strict()
      .parse(req.body);
    const s = await authenticate(db, input.nonce, input.signature as Hex);
    reply.setCookie("runloom_session", s.id, {
      httpOnly: true,
      secure: origin.startsWith("https:"),
      sameSite: "strict",
      path: "/",
      maxAge: 86400,
    });
    return { owner: s.owner, csrf: s.csrf, studioAccess: hasStudioAccess(s.owner) };
  });
  app.post("/api/auth/logout", async (req, reply) => {
    await db.query("DELETE FROM sessions WHERE id=$1", [
      hash(walletSessionKey(req.cookies.runloom_session!)),
    ]);
    reply.clearCookie("runloom_session", { path: "/" });
    return { ok: true };
  });
  app.get(
    "/api/alerts",
    async () =>
      (
        await db.query(
          "SELECT * FROM service_alerts ORDER BY id DESC LIMIT 100",
        )
      ).rows,
  );
  app.get("/api/metrics", async (req) => ({
    agents: (
      await db.query(
        "SELECT status,count(*)::int AS count FROM agents WHERE owner=$1 GROUP BY status",
        [(req as any).session.owner],
      )
    ).rows,
    transactions: (
      await db.query(
        "SELECT t.status,count(*)::int AS count FROM transactions t JOIN agents a ON a.id=t.agent_id WHERE a.owner=$1 GROUP BY t.status",
        [(req as any).session.owner],
      )
    ).rows,
    services: (await db.query("SELECT service,ok,updated_at FROM heartbeats"))
      .rows,
  }));
  app.get("/api/markets", async () => ({
    scope: "Montra on Elysium · HYPE",
    markets: (await loadManifest())?.chainId === ELYSIUM_CHAIN_ID
      ? (await marketStore(db).query(
        "SELECT token,curve,supported,reason,updated_at,snapshot FROM markets ORDER BY launched_at DESC LIMIT 100",
      )).rows
      : [],
  }));
  app.get(
    "/api/agents",
    async (req) =>
      (
        await db.query(
          "SELECT * FROM agents WHERE owner=$1 ORDER BY created_at DESC",
          [(req as any).session.owner],
        )
      ).rows,
  );
  app.post("/api/agents", async (req, reply) => {
    const key = z
      .string()
      .uuid()
      .parse(req.headers["x-idempotency-key"] || randomUUID());
    const agent = await createAgent(
      db,
      (req as any).session.owner,
      req.body,
      key,
    );
    reply.code(201);
    return agent;
  });
  app.get("/api/agents/:id", async (req) => {
    const agent = await owned(req);
    const [decisions, positions, transactions, totals] = await Promise.all([
      db.query(
        "SELECT * FROM decisions WHERE agent_id=$1 ORDER BY id DESC LIMIT 100",
        [agent.id],
      ),
      db.query("SELECT * FROM positions WHERE agent_id=$1", [agent.id]),
      db.query(
        "SELECT id,token,side,status,hash,error,created_at,intent FROM transactions WHERE agent_id=$1 ORDER BY created_at DESC LIMIT 100",
        [agent.id],
      ),
      db.query(
        "SELECT COALESCE(sum(realized_wei),0)::text AS realized,COALESCE(sum(fees_wei),0)::text AS fees,COALESCE(sum(gas_wei),0)::text AS gas FROM fills WHERE agent_id=$1",
        [agent.id],
      ),
    ]);
    const walletOnElysium = agent.wallet && (await loadManifest())?.chainId === ELYSIUM_CHAIN_ID;
    let balance: string | null = null;
    let balanceError: string | null = null;
    if (walletOnElysium)
      try {
        balance = (
          await rpcClient().getBalance({ address: agent.wallet as Address })
        ).toString();
      } catch {
        balanceError = "Balance unavailable: RPC read failed";
      }
    return {
      agent,
      decisions: decisions.rows,
      positions: positions.rows,
      transactions: transactions.rows.map(({ intent, ...transaction }) => ({
        ...transaction,
        hash: intent?.transactionHash || transaction.hash,
        hashType:
          intent?.selfFunded && !intent?.transactionHash
            ? "operation"
            : "transaction",
      })),
      totals: totals.rows[0],
      balance,
      balanceError,
      unrealized: walletOnElysium ? await unrealizedQuote(agent, positions.rows) : null,
      feeAssets: (
        await db.query(
          "SELECT fee_asset,COALESCE(sum(fee_amount),0)::text AS amount FROM fills WHERE agent_id=$1 GROUP BY fee_asset",
          [agent.id],
        )
      ).rows,
    };
  });
  app.post("/api/agents/:id/automatic-version", async (req) => {
    const a = await owned(req);
    if (a.status === "active")
      throw new Error("Pause scheduling before creating an automatic version");
    const key = z.string().uuid().parse(req.headers["x-idempotency-key"]);
    return createAgent(
      db,
      a.owner,
      {
        profile: { ...a.profile, name: `${a.profile.name.slice(0, 30)} Auto` },
        config: a.config,
      },
      key,
    );
  });
  app.get("/api/agents/:id/wallet-status", async (req) => {
    const agent = await owned(req);
    const { token } = z
      .object({ token: address.optional() })
      .strict()
      .parse(req.query);
    if (!agent.wallet) return { wallet: null };
    const manifest = await loadManifest();
    if (manifest?.chainId !== ELYSIUM_CHAIN_ID) throw new Error(elysiumExecutionBlocker);
    try {
      return await readWalletStatus(
        rpcClient(),
        agent,
        manifest.operator,
        token as Address | undefined,
        manifest.chainId,
      );
    } catch {
      throw new Error(
        "Could not read confirmed wallet status. Refresh status before sending another transaction.",
      );
    }
  });
  app.put("/api/agents/:id", async (req) => {
    const a = await owned(req);
    const { profile, config, version } = agentInput
      .extend({ version: z.number().int().positive() })
      .parse(req.body);
    await db.transaction(async (tx) => {
      const current = (
        await tx.query("SELECT * FROM agents WHERE id=$1 FOR UPDATE", [a.id])
      ).rows[0];
      if (current.status === "active" || current.status === "archived")
        throw new Error("Pause the agent before editing");
      const pending = (
        await tx.query(
          "SELECT id FROM transactions WHERE agent_id=$1 AND status IN ('preparing','signing','signed','submitted','reorg_review')",
          [a.id],
        )
      ).rows;
      if (pending.length)
        throw new Error("Reconcile pending transactions before editing");
      if (current.version !== version)
        throw new Error(
          "Settings changed in another session. Reload and review again",
        );
      const next = version + 1;
      await tx.query(
        "UPDATE agents SET profile=$1,config=$2,version=$3,status='awaiting authorization',updated_at=now() WHERE id=$4",
        [json(profile), json(config), next, a.id],
      );
      await tx.query(
        "INSERT INTO configurations(agent_id,version,config,hash) VALUES($1,$2,$3,$4)",
        [a.id, next, json(config), configHash(config)],
      );
    });
    return (await db.query("SELECT * FROM agents WHERE id=$1", [a.id])).rows[0];
  });
  app.post("/api/agents/:id/action", async (req) => {
    const a = await owned(req);
    const { action } = z
      .object({ action: z.enum(["pause", "archive", "authorize", "activate"]) })
      .strict()
      .parse(req.body);
    const next = transition(a, action);
    if (action === "activate") {
      const r = await elysiumReadiness(db);
      if (!r.ready) throw new Error(r.blockers.join("; "));
      if (!a.wallet) throw new Error("Agent wallet has not been verified");
      const c = rpcClient();
      const walletProblem = walletExecutionProblem(
        (await autoWalletMode(c, a.wallet as Address)).version,
      );
      if (walletProblem) throw new Error(walletProblem);
      requireSelfFundedReview(r.manifest!);
      const read = (functionName: any) =>
        c.readContract({
          address: a.wallet as Address,
          abi: walletAbi,
          functionName,
        } as any);
      const [owner, op, paused, expiry, onchainHash, balance] =
        await Promise.all([
          read("owner"),
          read("operator"),
          read("paused"),
          read("expiry"),
          read("configHash"),
          c.getBalance({ address: a.wallet as Address }),
        ]);
      if (String(owner).toLowerCase() !== a.owner)
        throw new Error("Agent wallet owner does not match your account");
      if (
        String(op).toLowerCase() !== r.manifest!.operator.toLowerCase() ||
        BigInt(expiry as any) <= BigInt(Math.floor(Date.now() / 1000)) ||
        onchainHash !== configHash(a.config)
      )
        throw new Error(
          "Approve spending limits for the current agent settings in Wallet & permissions",
        );
      if (paused)
        throw new Error(
          "Unpause the agent wallet in Wallet & permissions first",
        );
      const reserve =
        (BigInt(a.config.budgetWei) * BigInt(a.config.reserveBps)) / 10000n;
      const gasDeposit = await c.readContract({
        address: AGENT_ENTRY_POINT,
        abi: entryPointAbi,
        functionName: "balanceOf",
        args: [a.wallet as Address],
      });
      const gasEntryPoint = await c.readContract({
        address: a.wallet as Address,
        abi: selfFundedAbi,
        functionName: "entryPoint",
      });
      if (gasEntryPoint.toLowerCase() !== AGENT_ENTRY_POINT.toLowerCase())
        throw new Error("Unexpected gas account");
      if (a.status === "draft" && balance + gasDeposit < BigInt(a.config.budgetWei))
        throw new Error("Fund the full total budget before the first start. Existing agent funds count toward this amount.");
      if (
        balance < BigInt(a.config.orderWei) + reserve ||
        balance + gasDeposit <
          BigInt(a.config.orderWei) + reserve + BigInt(a.config.maxGasWei)
      )
        throw new Error(
          "Fund the agent wallet: its balance must cover one order, the protected reserve and gas allowance. Open Wallet & permissions to see the shortfall.",
        );
    }
    await db.query(
      "UPDATE agents SET status=$1,error=NULL,updated_at=now() WHERE id=$2",
      [next, a.id],
    );
    return {
      status: next,
      note:
        action === "pause"
          ? "Scheduling paused. Existing holdings and pending transactions remain. Revoke the operator on-chain to remove its permissions."
          : null,
    };
  });
  app.post("/api/agents/:id/preview", async (req) => {
    const a = await owned(req);
    const input = z
      .object({
        action: z.enum([
          "create-wallet",
          "fund",
          "withdraw",
          "revoke",
          "pause-wallet",
          "resume-wallet",
          "policy",
          "allow-market",
        ]),
        withdrawAll: z.boolean().optional(),
        amount: z
          .string()
          .regex(/^[0-9]+$/)
          .optional(),
        asset: address.optional(),
        token: address.optional(),
        minBuy: z
          .string()
          .regex(/^[1-9][0-9]*$/)
          .optional(),
        minSell: z
          .string()
          .regex(/^[1-9][0-9]*$/)
          .optional(),
        maxTokens: z
          .string()
          .regex(/^[1-9][0-9]*$/)
          .optional(),
        expiry: z.number().int().optional(),
      })
      .strict()
      .parse(req.body);
    const r = await elysiumReadiness();
    const emergency = ["withdraw", "revoke", "pause-wallet"].includes(
      input.action,
    );
    if (!emergency && !r.walletSetupReady)
      throw new Error(r.walletBlockers.join("; "));
    if (!r.manifest || !process.env.PONS_RPC_URL)
      throw new Error(
        "Verified deployment manifest and RPC are required for an exact owner transaction preview",
      );
    const m = r.manifest;
    await new PonsAdapter(rpcClient()).verify(m);
    let to: Address | undefined = a.wallet as Address,
      data: Hex = "0x",
      value = 0n;
    if (input.action === "create-wallet") {
      if (a.wallet)
        throw new Error(
          "This agent already has a wallet. Create an automatic version to preserve its existing wallet and funds.",
        );
      to = undefined;
      data = autoDeployment(a, m, Math.floor(Date.now() / 1000) + 7 * 86400);
    } else if (!a.wallet)
      throw new Error("Create and verify the agent wallet first");
    else if (input.action === "fund") {
      if (!input.amount || BigInt(input.amount) <= 0n)
        throw new Error("Enter a positive funding amount");
      value = BigInt(input.amount);
    } else if (input.action === "withdraw") {
      if (a.status === "active") throw new Error("Pause before withdrawal");
      if (input.withdrawAll) {
        if (input.asset)
          throw new Error("Withdraw all supports native ETH only");
        input.amount = (
          await rpcClient().getBalance({ address: a.wallet as Address })
        ).toString();
        if (
          hasAgentGasDeposit(
            (await autoWalletMode(rpcClient(), a.wallet as Address)).version,
          )
        ) {
          const deposit = await rpcClient().readContract({
            address: AGENT_ENTRY_POINT,
            abi: entryPointAbi,
            functionName: "balanceOf",
            args: [a.wallet as Address],
          });
          input.amount = (BigInt(input.amount) + deposit).toString();
        }
      }
      if (!input.amount || BigInt(input.amount) <= 0n)
        throw new Error("Enter a positive withdrawal amount");
      data = encodeFunctionData({
        abi: walletAbi,
        functionName: "withdraw",
        args: [(input.asset || zeroAddress) as Address, BigInt(input.amount)],
      });
      if (
        input.withdrawAll &&
        hasAgentGasDeposit(
          (await autoWalletMode(rpcClient(), a.wallet as Address)).version,
        )
      ) {
        data = encodeFunctionData({
          abi: selfFundedAbi,
          functionName: "withdrawAllETH",
        });
      }
    } else if (input.action === "revoke")
      data = encodeFunctionData({ abi: walletAbi, functionName: "revoke" });
    else if (
      input.action === "pause-wallet" ||
      input.action === "resume-wallet"
    )
      data = encodeFunctionData({
        abi: walletAbi,
        functionName: "setPaused",
        args: [input.action === "pause-wallet"],
      });
    else if (input.action === "policy") {
      if (
        !input.expiry ||
        input.expiry <= Date.now() / 1000 ||
        input.expiry > Date.now() / 1000 + 2592000
      )
        throw new Error("Authorization expiry must be within 30 days");
      const mode = await autoWalletMode(rpcClient(), a.wallet as Address);
      data =
        mode.version >= 2
          ? autoPolicyData(a, m, input.expiry, mode.version)
          : encodeFunctionData({
              abi: walletAbi,
              functionName: "setPolicy",
              args: [
                m.operator,
                configHash(a.config),
                BigInt(input.expiry),
                BigInt(a.config.orderWei),
                BigInt(a.config.maxDailySpendWei),
                BigInt(a.config.budgetWei),
                (BigInt(a.config.budgetWei) * BigInt(a.config.reserveBps)) /
                  10000n,
                BigInt(a.config.maxDailyTrades),
              ],
            });
    } else {
      if (!input.token || !input.minBuy || !input.minSell || !input.maxTokens)
        throw new Error(
          "Explicit token and owner-approved price and quantity bounds are required",
        );
      await watchMarket(db, rpcClient(), input.token as Address);
      data = encodeFunctionData({
        abi: walletAbi,
        functionName: "allowMarket",
        args: [
          input.token as Address,
          [
            true,
            BigInt(input.minBuy),
            BigInt(input.minSell),
            BigInt(input.maxTokens),
          ],
        ],
      });
    }
    const call = { account: a.owner as Address, to, data, value };
    try {
      await rpcClient().call(call);
    } catch {
      throw new Error(
        "The network could not validate this transaction. Nothing was sent. Check your wallet network and balance, then refresh setup and try again.",
      );
    }
    return {
      chainId: ELYSIUM_CHAIN_ID,
      from: a.owner,
      to,
      data,
      value: toHex(value),
      fee: await estimateOwnerFee(rpcClient(), call, m.chainId),
      request: input,
      action: input.action,
      ...(input.action === "withdraw"
        ? { withdrawalAmount: input.amount }
        : {}),
      recipient: input.action === "withdraw" ? a.owner : a.wallet,
      notice:
        input.action === "create-wallet"
          ? "Create an automatic-discovery wallet and approve these settings for 7 days. Runloom may choose verified native-ETH PONS tokens without per-token signatures. Order, daily/total budget, reserve, position count and slippage limits apply. No deposit or trade is sent by this creation. Activation is separate."
          : "Review in your wallet. A preview has not sent a transaction.",
      ...(input.action === "create-wallet"
        ? { automatic: true, config: a.config }
        : {}),
    };
  });
  app.post("/api/agents/:id/attach-wallet", async (req) => {
    const a = await owned(req);
    const { hash: txHash } = z
      .object({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) })
      .strict()
      .parse(req.body);
    const m = await loadManifest();
    if (m?.chainId !== ELYSIUM_CHAIN_ID) throw new Error(elysiumExecutionBlocker);
    const c = rpcClient();
    const receipt = await c.getTransactionReceipt({ hash: txHash as Hex });
    if (
      receipt.status !== "success" ||
      (await c.getBlockNumber()) < receipt.blockNumber + 12n
    )
      throw new Error("Wait for 12 confirmations");
    if (
      (await c.getBlock({ blockNumber: receipt.blockNumber })).hash !==
      receipt.blockHash
    )
      throw new Error("Transaction is not canonical");
    let wallet: Address | undefined;
    if (receipt.contractAddress)
      wallet = await verifyAutoCreation(c, a, m, txHash as Hex, receipt);
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== m.walletFactory.toLowerCase()) continue;
      const e = decodeEventLog({
        abi: parseAbi([
          "event WalletCreated(address indexed owner,address indexed wallet,bytes32 indexed salt)",
        ]),
        data: log.data,
        topics: log.topics,
      });
      if (
        e.args.owner.toLowerCase() === a.owner &&
        e.args.salt === keccak256(toHex(a.id))
      )
        wallet = e.args.wallet;
    }
    if (!wallet)
      throw new Error("No matching owner-created wallet in transaction");
    if (!receipt.contractAddress)
      await verifyWallet(c, wallet, a.owner as Address, m);
    if (a.wallet && a.wallet.toLowerCase() !== wallet.toLowerCase())
      throw new Error(
        "This agent already has a different wallet; replacing it could hide funds",
      );
    if (a.status === "active")
      throw new Error("Pause scheduling before attaching a wallet");
    const attached = await db.query(
      "UPDATE agents SET wallet=$1,status='unfunded',updated_at=now() WHERE id=$2 AND status <> 'active' AND (wallet IS NULL OR lower(wallet)=lower($1)) RETURNING id",
      [wallet, a.id],
    );
    if (!attached.rows.length)
      throw new Error(
        "Agent wallet changed during verification; refresh before continuing",
      );
    return { wallet, status: "unfunded" };
  });
  return app;
}
