import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { liveRelease } from "../shared/live-release";
import { requireSelfFundedReview } from "../server/auto-wallet";
import { operatorAccount } from "../server/operator-key";
import { parseManifest, rpcClient } from "../server/pons";
import { createReadBudget } from "../server/rpc-budget";
import {
  signSelfFundedOperation,
  UnsignedTradeSimulationRejected,
} from "../server/self-funded-signing";
import { allowedSignerRequest, signerAuthorized } from "./private-signer";
import { executionDatabase } from "./native-services";

interface Env {
  DATABASE_SERVICE: Fetcher;
  D1_AUTH_TOKEN?: string;
  EXECUTION_MODE?: string;
  OPERATOR_PRIVATE_KEY?: string;
  PONS_RPC_URL?: string;
  SIGNER_AUTH_TOKEN?: string;
  VERIFIED_MANIFEST_JSON?: string;
}

const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

async function readOperation(request: Request) {
  if (
    !request.body ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    throw new Error("An operation JSON body is required");
  const storage = new Uint8Array(8192);
  let size = 0;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > storage.byteLength) {
        await reader.cancel();
        throw new Error("Operation body exceeds 8192 bytes");
      }
      storage.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(storage.subarray(0, size)));
}

export default {
  async fetch(request: Request, env: Env) {
    if (!(await signerAuthorized(request, env.SIGNER_AUTH_TOKEN)))
      return reply({ error: "Unauthorized" }, 401);
    if (!allowedSignerRequest(request))
      return reply({ error: "Not found" }, 404);
    const { pathname } = new URL(request.url);
    try {
      const release = liveRelease({
        EXECUTION_MODE: env.EXECUTION_MODE,
        VERIFIED_MANIFEST_JSON: env.VERIFIED_MANIFEST_JSON,
      });
      const manifest = release
        ? parseManifest(JSON.parse(env.VERIFIED_MANIFEST_JSON!))
        : null;
      if (manifest) {
        if (manifest.chainId !== ELYSIUM_CHAIN_ID || !env.PONS_RPC_URL)
          throw new Error("Elysium signer configuration is incomplete");
        requireSelfFundedReview(manifest);
      }
      const account = await operatorAccount(
        {
          LIVE_TRADING_ENABLED: manifest ? "true" : "false",
          OPERATOR_PRIVATE_KEY: env.OPERATOR_PRIVATE_KEY,
        },
        manifest?.operator,
      );
      const db = executionDatabase(env.DATABASE_SERVICE, env.D1_AUTH_TOKEN);
      if (pathname === "/v1/health") {
        await db.query("SELECT 1");
        return reply({
          chainId: ELYSIUM_CHAIN_ID,
          operator: account?.address ?? null,
          selfFundedSigning: !!account,
          signingEnabled: !!account,
        });
      }
      if (pathname.startsWith("/v1/requests/")) {
        const key = decodeURIComponent(pathname.slice("/v1/requests/".length));
        const saved = (
          await db.query(
            "SELECT raw_tx,hash FROM signer_requests WHERE idempotency_key=$1",
            [key],
          )
        ).rows[0];
        return reply(
          saved
            ? { rawTransaction: saved.raw_tx, hash: saved.hash }
            : { status: "not_signed" },
        );
      }
      if (pathname === "/v1/sign" || !account || !manifest)
        return reply(
          { error: "Self-funded signing is disabled for this request" },
          400,
        );
      const signing = {
        operator: account.address,
        signHash: (hash: `0x${string}`) =>
          account.signMessage({ message: { raw: hash } }),
        enabled: true,
        manifest: async () => manifest,
        client: () => rpcClient(env.PONS_RPC_URL, createReadBudget()),
      };
      try {
        const body = await readOperation(request);
        return reply(
          await signSelfFundedOperation(
            db,
            signing,
            body,
            request.headers.get("idempotency-key"),
          ),
        );
      } catch (error) {
        if (error instanceof UnsignedTradeSimulationRejected)
          return reply({ error: error.message }, 409);
        return reply(
          {
            error:
              "Signing policy rejected this request; inspect persisted intent",
          },
          400,
        );
      }
    } catch {
      return reply({ error: "Private signer unavailable" }, 503);
    }
  },
} satisfies ExportedHandler<Env>;
