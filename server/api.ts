import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import type { DB } from "./db";
import type { ApiRouter } from "./api-router";
import { registerApi } from "./api-routes";

export { configHash } from "./config-hash";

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
  registerApi(app as unknown as ApiRouter, db, origin);
  return app;
}
