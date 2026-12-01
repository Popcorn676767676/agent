import type { Settings } from "./settings";
import { D1_ORIGIN } from "../shared/d1-protocol";
import { liveRelease } from "../shared/live-release";

export const PRIVATE_SIGNER_ORIGIN = "http://loopi-signer.internal";

export async function signerAuthorized(
  request: Request,
  token: string | undefined,
) {
  if (!token || token.length < 32) return false;
  const supplied = request.headers.get("authorization") || "";
  if (supplied.length > 256) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${token}`)),
  ]);
  const aa = new Uint8Array(a),
    bb = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < aa.length; i++) difference |= aa[i] ^ bb[i];
  return difference === 0;
}

export function allowedSignerRequest(request: Request) {
  const url = new URL(request.url);
  if (url.search || url.hash) return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  return (
    (request.method === "GET" && url.pathname === "/v1/health") ||
    (request.method === "POST" && url.pathname === "/v1/sign") ||
    (request.method === "POST" && url.pathname === "/v1/sign-user-operation") ||
    (request.method === "GET" &&
      /^\/v1\/requests\/[a-zA-Z0-9:_-]{10,200}$/.test(pathname))
  );
}

// This module is deployed in a separate Worker with no public route. The web
// Worker never receives operator material. Initial provisioning is keyless.
export function signerContainerEnvironment(settings: Settings) {
  if (
    (!(
      settings.DB_BACKEND === "d1" &&
      (settings.D1_AUTH_TOKEN?.length || 0) >= 32
    ) &&
      !settings.DATABASE_URL) ||
    !settings.PONS_RPC_URL ||
    (settings.SIGNER_AUTH_TOKEN?.length || 0) < 32
  )
    throw new Error("Private signer connection settings are incomplete");
  const live = liveRelease(settings);
  if (settings.OPERATOR_KEY_FILE)
    throw new Error("Cloudflare signer uses its encrypted operator secret");
  if (!live && settings.OPERATOR_PRIVATE_KEY)
    throw new Error("Standby signer must be keyless");
  if (live && !/^0x[0-9a-fA-F]{64}$/.test(settings.OPERATOR_PRIVATE_KEY || ""))
    throw new Error("Live signer requires its encrypted operator secret");
  return {
    NODE_ENV: "production",
    DEPLOYMENT_REVISION: settings.DEPLOYMENT_REVISION || "unversioned",
    APP_ORIGIN: "https://loopi-signer.internal",
    DATABASE_TLS: "verify-full",
    ...(settings.DB_BACKEND === "d1"
      ? {
          DB_BACKEND: "d1",
          D1_URL: D1_ORIGIN,
          D1_AUTH_TOKEN: settings.D1_AUTH_TOKEN!,
        }
      : { DATABASE_URL: settings.DATABASE_URL! }),
    PONS_RPC_URL: settings.PONS_RPC_URL,
    ...(settings.PONS_RPC_MIN_SPACING_MS
      ? { PONS_RPC_MIN_SPACING_MS: settings.PONS_RPC_MIN_SPACING_MS }
      : {}),
    SIGNER_AUTH_TOKEN: settings.SIGNER_AUTH_TOKEN!,
    SIGNER_HOST: "0.0.0.0",
    SIGNER_PORT: "3002",
    LIVE_TRADING_ENABLED: live ? "true" : "false",
    ...(live
      ? {
          VERIFIED_MANIFEST_JSON: settings.VERIFIED_MANIFEST_JSON!,
          OPERATOR_PRIVATE_KEY: settings.OPERATOR_PRIVATE_KEY!,
        }
      : {}),
  };
}
