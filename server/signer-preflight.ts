import { heartbeat, type DB } from "./db";
import { safeSignerUrl } from "./launch-checks";
import { CHAIN_ID } from "./pons";

// Provisioning test only: refuse live signers, prove auth and disabled signing.
export async function signerPreflight(
  db: DB,
  env: NodeJS.ProcessEnv = process.env,
  request = fetch,
  chainId: number = CHAIN_ID,
) {
  try {
    if (
      env.LIVE_TRADING_ENABLED === "true" ||
      !safeSignerUrl(env.SIGNER_URL, env.SIGNER_TRANSPORT) ||
      (env.SIGNER_AUTH_TOKEN?.length || 0) < 32
    )
      throw new Error();
    const origin = env.SIGNER_URL!.replace(/\/$/, "");
    const headers = { authorization: `Bearer ${env.SIGNER_AUTH_TOKEN}` };
    const opts = () => ({
      redirect: "error" as const,
      signal: AbortSignal.timeout(30000),
    });
    const denied = await request(origin + "/v1/health", opts());
    await denied.body?.cancel();
    if (denied.status !== 401) throw new Error();
    const health = await request(origin + "/v1/health", { ...opts(), headers });
    if (!health.ok) throw new Error();
    const value = (await health.json()) as any;
    if (
      value.chainId !== chainId ||
      value.operator !== null ||
      value.signingEnabled !== false
    )
      throw new Error();
    const sign = await request(origin + "/v1/sign", {
      ...opts(),
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: "{}",
    });
    await sign.body?.cancel();
    if (sign.status !== 400) throw new Error();
    await heartbeat(
      db,
      "signer-transport",
      true,
      "Private binding, service authentication and keyless rejection verified",
    );
    await heartbeat(
      db,
      "signer",
      false,
      "Keyless provisioning: no operator key or live authorization",
    );
    return {
      connected: true,
      authenticated: true,
      signingEnabled: false,
      operator: null,
    };
  } catch {
    await heartbeat(
      db,
      "signer-transport",
      false,
      "Private signer preflight failed; no raw provider details logged",
    );
    return {
      connected: false,
      authenticated: false,
      signingEnabled: false,
      operator: null,
    };
  }
}

export function engineServices(value: string | undefined) {
  if (value === "none") return [];
  if (value === undefined || value === "indexer,worker")
    return ["indexer", "worker"];
  throw new Error("ENGINE_SERVICES must be none or indexer,worker");
}
