import "dotenv/config";
import { readFileSync } from "node:fs";
import { validD1Connection } from "../shared/d1-protocol";

// Only explicit secret names may be loaded. Values and connection strings never enter logs.
export function loadEnvironment(env: NodeJS.ProcessEnv = process.env) {
  for (const name of [
    "DATABASE_URL",
    "D1_AUTH_TOKEN",
    "PONS_RPC_URL",
    "AGENT_BUNDLER_URL",
    "SIGNER_AUTH_TOKEN",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
  ]) {
    const file = env[`${name}_FILE`];
    if (!file) continue;
    if (env[name])
      throw new Error(`Configure either ${name} or ${name}_FILE, not both`);
    try {
      env[name] = readFileSync(file, "utf8").trim();
    } catch {
      throw new Error(`Cannot read mounted ${name}_FILE`);
    }
    if (!env[name]) throw new Error(`Mounted ${name}_FILE is empty`);
  }
  if (env.NODE_ENV === "production") {
    if (!env.DATABASE_URL && !validD1Connection(env))
      throw new Error(
        "Production requires durable D1 or PostgreSQL; embedded storage is development-only",
      );
    let origin: URL;
    try {
      origin = new URL(env.APP_ORIGIN || "");
    } catch {
      throw new Error("Production requires an exact APP_ORIGIN");
    }
    if (
      origin.protocol !== "https:" ||
      origin.origin !== env.APP_ORIGIN ||
      origin.username ||
      origin.password
    )
      throw new Error(
        "Production APP_ORIGIN must be an HTTPS origin without a path",
      );
    if (
      env.DB_BACKEND === "d1" &&
      (env.DATABASE_URL || !validD1Connection(env))
    )
      throw new Error(
        "D1 must use its private service and cannot share a PostgreSQL connection",
      );
    if (env.DB_BACKEND !== "d1" && env.DATABASE_TLS !== "verify-full")
      throw new Error(
        "Production database connections require DATABASE_TLS=verify-full",
      );
  }
  if (
    env.LIVE_TRADING_ENABLED &&
    !["true", "false"].includes(env.LIVE_TRADING_ENABLED)
  )
    throw new Error("LIVE_TRADING_ENABLED must be true or false");
}

loadEnvironment();
