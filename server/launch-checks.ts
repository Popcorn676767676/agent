import { lifecycleVerified } from "../shared/verification-policy";
import { isAddress, zeroAddress } from "viem";
import type { VerifiedManifest } from "./pons";
import { telegramConfigured } from "./telegram-alerts";
import { validD1Connection } from "../shared/d1-protocol";

export type LaunchCheck = { check: string; ok: boolean; next: string };
export function safeSignerUrl(
  value: string | undefined,
  transport?: string,
): boolean {
  try {
    const url = new URL(value || "");
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/" &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) ||
        (transport === "cloudflare-binding" &&
          url.origin === "http://loopi-signer.internal"))
    );
  } catch {
    return false;
  }
}

// Configuration inventory only. A passing inventory never authorizes a trade.
export function launchChecks(
  env: NodeJS.ProcessEnv,
  manifest: VerifiedManifest | null,
): LaunchCheck[] {
  const validUrl = (value: string | undefined, protocols: string[]) => {
    try {
      return protocols.includes(new URL(value || "").protocol);
    } catch {
      return false;
    }
  };
  const add = (check: string, ok: boolean, next: string) => ({
    check,
    ok,
    next: ok ? "Configured; verify on deployed infrastructure" : next,
  });
  const operator = env.OPERATOR_ADDRESS;
  return [
    add(
      "Canonical HTTPS origin",
      validUrl(env.APP_ORIGIN, ["https:"]) &&
        new URL(env.APP_ORIGIN!).origin === env.APP_ORIGIN &&
        !new URL(env.APP_ORIGIN!).username &&
        !new URL(env.APP_ORIGIN!).password &&
        !new URL(env.APP_ORIGIN!).hostname.endsWith("example.com"),
      "Choose the final HTTPS origin; workers.dev is sufficient",
    ),
    add(
      env.DB_BACKEND === "d1"
        ? "Cloudflare D1 private database"
        : "Production PostgreSQL with verified TLS",
      env.DB_BACKEND === "d1"
        ? validD1Connection(env)
        : validUrl(env.DATABASE_URL, ["postgres:", "postgresql:"]) &&
            env.DATABASE_TLS === "verify-full",
      env.DB_BACKEND === "d1"
        ? "Bind the private loopi-database service and its authentication secret"
        : "Provide a managed PostgreSQL endpoint via a mounted secret and verify-full TLS",
    ),
    add(
      "Production RPC",
      validUrl(env.PONS_RPC_URL, ["https:"]) &&
        !new URL(env.PONS_RPC_URL!).hostname.endsWith("chain.robinhood.com"),
      "Provide a production Robinhood mainnet RPC with archive/log access; public RPC is diagnostics only",
    ),
    add(
      "Verified indexing start block",
      /^[1-9][0-9]*$/.test(env.PONS_START_BLOCK || ""),
      "Verify the PONS factory deployment block; do not substitute the current block",
    ),
    add(
      "Deployed contract manifest",
      Boolean(manifest),
      "Deploy reviewed wallet factory/executor/quoter through an owner-approved wallet and verify identities",
    ),
    add(
      "Documented release review",
      Boolean(manifest?.reviewed && manifest.sourceReviewId.trim()),
      "Supply the factual review reference for the final deployed build; self-review is not an independent audit",
    ),
    add(
      "Fork evidence and approved verification path",
      Boolean(manifest && lifecycleVerified(manifest)),
      "Complete fork verification and either public testnet or the recorded owner-approved direct-mainnet path",
    ),
    add(
      "Dedicated operator address",
      Boolean(
        operator &&
        isAddress(operator) &&
        operator.toLowerCase() !== zeroAddress &&
        manifest?.operator.toLowerCase() === operator.toLowerCase(),
      ),
      "Provide the dedicated operator public address matching the manifest; keep its key outside chat",
    ),
    add(
      "Restricted signer transport",
      safeSignerUrl(env.SIGNER_URL, env.SIGNER_TRANSPORT),
      "Configure loopback, authenticated HTTPS or the private Cloudflare service binding",
    ),
    add(
      "Signer authentication secret",
      (env.SIGNER_AUTH_TOKEN?.length || 0) >= 32,
      "Mount a random service token of at least 32 characters in engine and signer",
    ),
    add(
      "External alert destination",
      telegramConfigured(env),
      "Configure Telegram bot/chat secrets, explicitly enable alerts and verify delivery; in-process alerts do not detect a stopped host",
    ),
  ];
}
