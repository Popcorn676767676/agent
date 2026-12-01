export type Settings = Record<string, string | undefined>;
import { D1_ORIGIN } from "../shared/d1-protocol";
import { liveRelease } from "../shared/live-release";

// Container TCP fetchers use Cloudflare's private transport, not public TLS.
// Keep the public origin validation at the gateway and preserve request bodies.
export function containerRequest(request: Request) {
  const target = new URL(request.url);
  target.protocol = "http:";
  return new Request(target, request);
}

// Private operational logs must not expose settings or provider connection URLs.
export function containerDiagnostic(
  error: unknown,
  secrets: (string | undefined)[],
) {
  let message =
    error instanceof Error ? error.message : "Unknown container error";
  for (const secret of secrets)
    if (secret) message = message.split(secret).join("[secret]");
  return message
    .replace(/(?:https?|postgres(?:ql)?):\/\/[^\s"']+/gi, "[endpoint]")
    .replace(
      /(?:password|token|secret|authorization|cookie)\s*[:=]\s*[^\s,;]+/gi,
      "[credential]",
    )
    .replace(/(?:0x)?[a-f0-9]{32,}/gi, "[identifier]")
    .split("\n")[0]
    .slice(0, 300);
}

export function containerEnvironment(
  settings: Settings,
  role: "web" | "engine",
) {
  const origin = settings.APP_ORIGIN;
  if (
    !origin ||
    origin.includes("example.com") ||
    new URL(origin).origin !== origin ||
    !origin.startsWith("https://")
  )
    throw new Error(
      "Configure the public HTTPS APP_ORIGIN before starting LOOPI",
    );
  const d1 = settings.DB_BACKEND === "d1";
  if (d1 && (settings.D1_AUTH_TOKEN?.length || 0) < 32)
    throw new Error("Private D1 database authentication is missing");
  if (!d1 && !settings.DATABASE_URL)
    throw new Error("External PostgreSQL secret is missing");
  const result: Record<string, string> = {
    NODE_ENV: "production",
    HOST: "0.0.0.0",
    PORT: "3001",
    APP_ORIGIN: origin,
    DATABASE_TLS: "verify-full",
    TRUST_PROXY: role === "web" ? "true" : "false",
    LIVE_TRADING_ENABLED: liveRelease(settings) ? "true" : "false",
  };
  if (d1)
    Object.assign(result, {
      DB_BACKEND: "d1",
      D1_URL: D1_ORIGIN,
      D1_AUTH_TOKEN: settings.D1_AUTH_TOKEN!,
    });
  // The admin secret belongs only to the web service.
  if (role === "web" && settings.ADMIN_PASSWORD) result.ADMIN_PASSWORD = settings.ADMIN_PASSWORD;
  for (const key of [
    "DATABASE_URL",
    "PONS_RPC_URL",
    "ELYSIUM_READ_RPC_URL",
    "AGENT_BUNDLER_URL",
    "AGENT_BUNDLER_PROVIDER",
    "PONS_RPC_MIN_SPACING_MS",
    "PONS_START_BLOCK",
    "PONS_CONFIRMATIONS",
    "PONS_LOG_BLOCK_RANGE",
    "PONS_INDEX_BATCH_BLOCKS",
    "PONS_INDEX_RPC_URL",
    "PONS_ARCHIVE_RPC_URL",
    "MARKET_DATA_MODE",
    "DEPLOYMENT_REVISION",
    "VERIFIED_MANIFEST_JSON",
  ])
    if (settings[key] && !(d1 && key === "DATABASE_URL"))
      result[key] = settings[key]!;
  if (
    role === "engine" &&
    (!result.PONS_RPC_URL || !/^\d+$/.test(result.PONS_START_BLOCK || ""))
  )
    throw new Error("Engine requires RPC and verified deployment start block");
  if (role === "engine") {
    // Keep web and private-signer request budgets unchanged during catch-up.
    if (settings.ENGINE_RPC_MIN_SPACING_MS)
      result.PONS_RPC_MIN_SPACING_MS = settings.ENGINE_RPC_MIN_SPACING_MS;
    // UI releases must not restart the indexer. Keep the legacy fallback for
    // existing deployments; release configs explicitly pin the engine revision.
    if (settings.ENGINE_DEPLOYMENT_REVISION)
      result.DEPLOYMENT_REVISION = settings.ENGINE_DEPLOYMENT_REVISION;
    for (const key of [
      "TELEGRAM_ALERTS_ENABLED",
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_CHAT_ID",
    ])
      if (settings[key]) result[key] = settings[key]!;
    result.ENGINE_SERVICES =
      settings.BACKGROUND_ENABLED === "true" ? "indexer,worker" : "none";
    if (settings.SIGNER_AUTH_TOKEN) {
      if (settings.SIGNER_AUTH_TOKEN.length < 32)
        throw new Error("Signer authentication secret is too short");
      result.SIGNER_AUTH_TOKEN = settings.SIGNER_AUTH_TOKEN;
      result.SIGNER_URL = "http://loopi-signer.internal";
      result.SIGNER_TRANSPORT = "cloudflare-binding";
    }
  }
  return result;
}

export function gatewayHeaders(original: Headers, clientIp: string | null) {
  const headers = new Headers(original);
  for (const key of [
    "forwarded",
    "x-forwarded-for",
    "x-real-ip",
    "x-forwarded-host",
    "x-forwarded-proto",
  ])
    headers.delete(key);
  if (clientIp) headers.set("x-forwarded-for", clientIp);
  headers.set("x-forwarded-proto", "https");
  return headers;
}
