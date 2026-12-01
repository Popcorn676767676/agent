import { ELYSIUM_CHAIN_ID, walletSessionKey } from "../shared/network";
import {
  getAddress,
  isAddress,
  keccak256,
  toHex,
  verifyMessage,
  type Hex,
} from "viem";
import { z } from "zod";
import { earlyAccessInput } from "../shared/early-access";
import { hasStudioAccess, STUDIO_ACCESS_ERROR } from "../shared/studio-access";
import { adminRevision, equalRevision } from "../shared/admin-auth";
import { agentInput } from "../shared/config";
import { canonical } from "../shared/canonical";
import { ELYSIUM_LAUNCH_OWNER } from "../shared/verification-policy";
import elysiumDeployments from "../config/elysium-deployments.json";

// Structural types keep this adapter testable against the real local D1 runtime.
export interface Statement {
  bind(...values: (string | number | null)[]): Statement;
  first<T = Record<string, any>>(): Promise<T | null>;
  all<T = Record<string, any>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface StudioDatabase {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}
export interface StudioEnv {
  DB: StudioDatabase;
  APP_ORIGIN: string;
  ADMIN_PASSWORD?: string;
  ELYSIUM_DEPLOYMENT_BUNDLE_ID?: string;
}
const cookieName = "__Host-runloom_session";
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (s: string) =>
  hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
  );
const configHash = (value: unknown) => keccak256(toHex(canonical(value)));
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const response = (
  value: unknown,
  status = 200,
  extra: Record<string, string> = {},
) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });
function sessionToken(request: Request) {
  const raw = request.headers
    .get("cookie")
    ?.split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
  return raw && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}
async function readBody(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new ApiError(415, "Use application/json");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "Request body is missing");
  let size = 0,
    text = "";
  const decoder = new TextDecoder();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 262144) {
      await reader.cancel();
      throw new ApiError(413, "Request is too large");
    }
    text += decoder.decode(part.value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new ApiError(400, "Invalid JSON");
  }
}
function agent(row: Record<string, any>) {
  const { config_hash, request_key, request_digest, ...publicRow } = row;
  return {
    ...publicRow,
    profile: JSON.parse(row.profile),
    config: JSON.parse(row.config),
  };
}
export async function cleanupStudio(db: StudioDatabase) {
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        "DELETE FROM auth_nonces WHERE nonce IN (SELECT nonce FROM auth_nonces WHERE expires_at < ? LIMIT 1000)",
      )
      .bind(now),
    db
      .prepare(
        "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at < ? LIMIT 1000)",
      )
      .bind(now),
    db
      .prepare(
        "DELETE FROM rate_limits WHERE key IN (SELECT key FROM rate_limits WHERE expires_at < ? LIMIT 1000)",
      )
      .bind(now),
  ]);
}
export async function studioApi(
  request: Request,
  env: StudioEnv,
): Promise<Response> {
  try {
    const url = new URL(request.url),
      path = url.pathname,
      method = request.method;
    if (url.origin !== env.APP_ORIGIN || !env.APP_ORIGIN.startsWith("https://"))
      throw new ApiError(403, "Unexpected application origin");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(method) &&
      request.headers.get("origin") !== env.APP_ORIGIN
    )
      throw new ApiError(403, "Request origin is not allowed");
    if (method === "GET" && path === "/api/livez") {
      await env.DB.prepare("SELECT 1").first();
      return response({
        status: "ok",
        deployment: "cloud-studio",
        backend: "connected",
      });
    }
    const verifiedDeployments = env.ELYSIUM_DEPLOYMENT_BUNDLE_ID === elysiumDeployments.bundleId
      ? elysiumDeployments
      : null;
    const signingBlockers = [
      verifiedDeployments
        ? "Independent contract review is pending."
        : "Deployment verification and independent contract review are pending.",
      "The execution RPC, indexer, trading worker and isolated signer are not connected to this deployment.",
      "Mainnet trading requires an active transaction service and owner-approved permissions and funding for each agent.",
    ];
    if (method === "GET" && path === "/api/platform")
      return response({
        owner: ELYSIUM_LAUNCH_OWNER,
        chainId: ELYSIUM_CHAIN_ID,
        verifiedDeployments,
        executionEnabled: false,
        blocker: verifiedDeployments
          ? "Both contracts are verified on Elysium. Trading is awaiting execution setup."
          : signingBlockers[0],
      });
    if (method === "GET" && path === "/api/health") {
      await env.DB.prepare("SELECT 1").first();
      return response({
        status: "blocked",
        deployment: "cloud-studio",
        capabilities: { walletLogin: true, cloudSaving: true, trading: false },
        verifiedDeployments,
        blockers: signingBlockers,
        services: [],
        scope: "Montra on Elysium · HYPE",
        protocolRisk:
          "Wallet sign-in does not authorize trading or create a funded agent wallet.",
      });
    }
    // D1-backed counters are atomic across isolates. Never trust a client-supplied forwarding header.
    const bucket = Math.floor(Date.now() / 60000);
    const group =
      path === "/api/admin/login" ? "admin-login" : path === "/api/early-access" ? "early-access" : path === "/api/auth/challenge"
        ? "challenge"
        : path === "/api/auth/verify"
          ? "verify"
          : "api";
    const rateKey = await hash(
      `${request.headers.get("cf-connecting-ip") || "local"}:${group}:${bucket}`,
    );
    const rate = await env.DB.prepare(
      "INSERT INTO rate_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count",
    )
      .bind(rateKey, (bucket + 2) * 60000)
      .first<{ count: number }>();
    if (
      (rate?.count || 0) >
      (group === "admin-login" ? 5 : group === "challenge" || group === "early-access" ? 10 : group === "verify" ? 30 : 120)
    )
      throw new ApiError(429, "Too many requests. Try again in a minute.");

    if (path.startsWith("/api/admin/")) {
      const secret = env.ADMIN_PASSWORD?.trim();
      const adminCookie = request.headers.get("cookie")?.split(";").map(x => x.trim()).find(x => x.startsWith("loopi_admin="))?.slice(12);
      const cookieOptions = "HttpOnly; Secure; SameSite=Strict; Path=/api/admin";
      if (path === "/api/admin/login" && method === "POST") {
        const input = z.object({ password: z.string().min(1).max(1024) }).strict().parse(await readBody(request));
        if (!secret) throw new ApiError(503, "Administrator password is not configured yet");
        const revision = await adminRevision(secret, env.APP_ORIGIN);
        if (!equalRevision(revision, await adminRevision(input.password, env.APP_ORIGIN))) throw new ApiError(401, "Incorrect password");
        const id = random(), csrf = random();
        await env.DB.prepare("INSERT INTO sessions(id,owner,csrf,expires_at) VALUES(?,?,?,?)").bind(await hash(id), revision, csrf, Date.now() + 8 * 3600000).run();
        if (adminCookie) await env.DB.prepare("DELETE FROM sessions WHERE id=?").bind(await hash(adminCookie)).run();
        return response({ authenticated: true, csrf }, 200, { "Set-Cookie": `loopi_admin=${id}; ${cookieOptions}; Max-Age=28800` });
      }
      if (!secret || !adminCookie) throw new ApiError(401, "Sign in with the administrator password");
      const admin = await env.DB.prepare("SELECT owner,csrf FROM sessions WHERE id=? AND expires_at>?").bind(await hash(adminCookie), Date.now()).first<{ owner: string; csrf: string }>();
      if (!admin || !equalRevision(admin.owner, await adminRevision(secret, env.APP_ORIGIN))) throw new ApiError(401, "Session expired. Sign in again");
      if (method !== "GET" && request.headers.get("x-csrf-token") !== admin.csrf) throw new ApiError(403, "Invalid request token");
      if (path === "/api/admin/session" && method === "GET") return response({ authenticated: true, csrf: admin.csrf });
      if (path === "/api/admin/logout" && method === "POST") {
        await env.DB.prepare("DELETE FROM sessions WHERE id=?").bind(await hash(adminCookie)).run();
        return response({ ok: true }, 200, { "Set-Cookie": `loopi_admin=; ${cookieOptions}; Max-Age=0` });
      }
      if (path === "/api/admin/early-access" && method === "GET") {
        const row = await env.DB.prepare("SELECT count(*) AS total, count(CASE WHEN status='pending' THEN 1 END) AS pending, max(created_at) AS latest FROM early_access_requests").first<{ total: number; pending: number; latest: string | null }>();
        return response({ total: Number(row!.total), pending: Number(row!.pending), latest: row!.latest });
      }
      throw new ApiError(404, "Endpoint not found");
    }
    if (method === "POST" && path === "/api/early-access") {
      const { wallet } = earlyAccessInput.parse(await readBody(request));
      await env.DB.prepare(
        "INSERT INTO early_access_requests(wallet) VALUES(?) ON CONFLICT(wallet) DO NOTHING",
      ).bind(wallet).run();
      return response({ received: true });
    }
    if (method === "POST" && path === "/api/auth/challenge") {
      const input = z
        .object({
          address: z.string().refine(isAddress),
          chainId: z.literal(ELYSIUM_CHAIN_ID),
        })
        .strict()
        .parse(await readBody(request));
      const nonce = random(),
        now = Date.now();
      const message = `${new URL(env.APP_ORIGIN).host} wants you to sign in with your Ethereum account:\n${getAddress(input.address)}\n\nSign in to Runloom. This signature does not authorize trades or spending.\n\nURI: ${env.APP_ORIGIN}\nVersion: 1\nChain ID: ${ELYSIUM_CHAIN_ID}\nNonce: ${nonce}\nIssued At: ${new Date(now).toISOString()}\nExpiration Time: ${new Date(now + 300000).toISOString()}`;
      await env.DB.prepare(
        "INSERT INTO auth_nonces(nonce,address,message,expires_at) VALUES(?,?,?,?)",
      )
        .bind(nonce, input.address.toLowerCase(), message, now + 300000)
        .run();
      return response({ nonce, message });
    }
    if (method === "POST" && path === "/api/auth/verify") {
      const input = z
        .object({
          nonce: z.string().regex(/^[0-9a-f]{64}$/),
          signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
        })
        .strict()
        .parse(await readBody(request));
      // Consume first: simultaneous replays cannot both issue a session, even across different Workers.
      const challenge = await env.DB.prepare(
        "UPDATE auth_nonces SET used=1 WHERE nonce=? AND used=0 AND expires_at>? RETURNING address,message",
      )
        .bind(input.nonce, Date.now())
        .first<{ address: Hex; message: string }>();
      let valid = false;
      if (challenge?.message.includes(`\nChain ID: ${ELYSIUM_CHAIN_ID}\n`))
        try {
          valid = await verifyMessage({
            address: challenge.address,
            message: challenge.message,
            signature: input.signature as Hex,
          });
        } catch {
          /* Invalid signature. */
        }
      if (!challenge || !valid)
        throw new ApiError(401, "Signature rejected, expired or already used");
      const id = random(),
        csrf = random();
      await env.DB.prepare(
        "INSERT INTO sessions(id,owner,csrf,expires_at) VALUES(?,?,?,?)",
      )
        .bind(await hash(walletSessionKey(id)), challenge.address, csrf, Date.now() + 86400000)
        .run();
      return response({ owner: challenge.address, csrf, studioAccess: hasStudioAccess(challenge.address) }, 200, {
        "Set-Cookie": `${cookieName}=${id}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`,
      });
    }
    const token = sessionToken(request);
    const session = token
      ? await env.DB.prepare(
          "SELECT owner,csrf FROM sessions WHERE id=? AND expires_at>?",
        )
          .bind(await hash(walletSessionKey(token)), Date.now())
          .first<{ owner: string; csrf: string }>()
      : null;
    if (path === "/api/session" && method === "GET")
      return response(session && !session.owner.startsWith("admin:")
        ? { ...session, studioAccess: hasStudioAccess(session.owner) }
        : { owner: null, studioAccess: false });
    if (!session || session.owner.startsWith("admin:"))
      throw new ApiError(401, "Connect and authenticate your wallet first");
    if (
      method !== "GET" &&
      request.headers.get("x-csrf-token") !== session.csrf
    )
      throw new ApiError(403, "Invalid request token");
    if (method === "POST" && path === "/api/auth/logout") {
      await env.DB.prepare("DELETE FROM sessions WHERE id=?")
        .bind(await hash(walletSessionKey(token!)))
        .run();
      return response({ ok: true }, 200, {
        "Set-Cookie": `${cookieName}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`,
      });
    }
    if (!hasStudioAccess(session.owner))
      return response({ error: STUDIO_ACCESS_ERROR, code: "STUDIO_ACCESS_REQUIRED" }, 403);
    if (path === "/api/agents" && method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT * FROM agents WHERE owner=? ORDER BY created_at DESC",
      )
        .bind(session.owner)
        .all();
      return response(rows.results.map(agent));
    }
    if (path === "/api/agents" && method === "POST") {
      const { profile, config } = agentInput.parse(await readBody(request));
      const key = z
        .string()
        .uuid()
        .parse(request.headers.get("x-idempotency-key"));
      const digest = configHash({ profile, config }),
        now = new Date().toISOString();
      await env.DB.prepare(
        "INSERT INTO agents(id,owner,profile,config,config_hash,request_key,request_digest,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM agents WHERE owner=?)<100 ON CONFLICT(owner,request_key) DO NOTHING",
      )
        .bind(
          crypto.randomUUID(),
          session.owner,
          JSON.stringify(profile),
          JSON.stringify(config),
          configHash(config),
          key,
          digest,
          now,
          now,
          session.owner,
        )
        .run();
      const row = await env.DB.prepare(
        "SELECT * FROM agents WHERE owner=? AND request_key=?",
      )
        .bind(session.owner, key)
        .first();
      if (!row)
        throw new ApiError(
          409,
          "This account has reached its 100-agent storage limit",
        );
      if (row.request_digest !== digest)
        throw new ApiError(
          409,
          "This save request already created different settings. Reload your agent list.",
        );
      return response(agent(row), 201);
    }
    const match =
      /^\/api\/agents\/([^/]+)(?:\/(action|preview|attach-wallet))?$/.exec(
        path,
      );
    if (match) {
      const row = await env.DB.prepare(
        "SELECT * FROM agents WHERE id=? AND owner=?",
      )
        .bind(match[1], session.owner)
        .first();
      if (!row) throw new ApiError(404, "Agent not found");
      if (!match[2] && method === "GET")
        return response({
          agent: agent(row),
          decisions: [],
          positions: [],
          transactions: [],
          totals: { realized: "0", fees: "0", gas: "0" },
          balance: null,
          balanceError: "Agent wallet has not been deployed",
          unrealized: { value: null, reason: "No execution connected" },
          feeAssets: [],
        });
      if (!match[2] && method === "PUT") {
        const { profile, config, version } = agentInput
          .extend({ version: z.number().int().positive() })
          .parse(await readBody(request));
        const changed = await env.DB.prepare(
          "UPDATE agents SET profile=?,config=?,config_hash=?,version=version+1,status='awaiting authorization',updated_at=? WHERE id=? AND owner=? AND version=? AND status NOT IN ('active','archived') RETURNING *",
        )
          .bind(
            JSON.stringify(profile),
            JSON.stringify(config),
            configHash(config),
            new Date().toISOString(),
            row.id,
            session.owner,
            version,
          )
          .first();
        if (!changed)
          throw new ApiError(
            409,
            "Settings changed or agent is archived. Reload and review again.",
          );
        return response(agent(changed));
      }
      if (method === "POST" && match[2] === "action") {
        const { action } = z
          .object({
            action: z.enum(["pause", "archive", "authorize", "activate"]),
          })
          .strict()
          .parse(await readBody(request));
        if (action === "activate")
          throw new ApiError(409, signingBlockers.join(" "));
        const status =
          action === "pause"
            ? "paused"
            : action === "archive"
              ? "archived"
              : "awaiting authorization";
        const changed = await env.DB.prepare(
          "UPDATE agents SET status=?,updated_at=? WHERE id=? AND owner=? AND status!='archived' RETURNING status",
        )
          .bind(status, new Date().toISOString(), row.id, session.owner)
          .first();
        if (!changed)
          throw new ApiError(409, "Archived agents cannot be changed");
        return response({
          status,
          note: "Configuration status updated. No on-chain action was performed.",
        });
      }
      if (method === "POST" && ["preview", "attach-wallet"].includes(match[2]))
        throw new ApiError(409, signingBlockers.join(" "));
    }
    if (method === "GET" && path === "/api/metrics")
      return response({
        agents: (
          await env.DB.prepare(
            "SELECT status,count(*) AS count FROM agents WHERE owner=? GROUP BY status",
          )
            .bind(session.owner)
            .all()
        ).results,
        transactions: [],
        services: [],
      });
    if (method === "GET" && path === "/api/alerts") return response([]);
    if (method === "GET" && path === "/api/markets")
      return response({
        scope: "Market indexer is not connected",
        markets: [],
      });
    throw new ApiError(404, "Endpoint not found");
  } catch (error) {
    if (error instanceof ApiError)
      return response({ error: error.message }, error.status);
    if (error instanceof z.ZodError)
      return response(
        { error: "Invalid request. Review the supplied fields." },
        400,
      );
    return response(
      { error: "Application database is unavailable. Please try again later." },
      503,
    );
  }
}
