import "./environment";
import Fastify from "fastify";
import { openDb, migrate, heartbeat } from "./db";
import { runLoops } from "./runtime";
import { signerPreflight, engineServices } from "./signer-preflight";

if (!process.env.DATABASE_URL && process.env.DB_BACKEND !== "d1")
  throw new Error("Engine requires durable D1 or PostgreSQL");
const db = await openDb();
const services = engineServices(process.env.ENGINE_SERVICES);
await migrate(db);
const app = Fastify({ logger: false });
app.get("/health", async (_req, reply) => {
  try {
    await db.query("SELECT 1");
    return {
      status: "running",
      services,
      revision: process.env.DEPLOYMENT_REVISION || "",
      live: process.env.LIVE_TRADING_ENABLED === "true",
      marketDataMode: process.env.MARKET_DATA_MODE || "archive",
    };
  } catch {
    return reply.code(503).send({ status: "unavailable" });
  }
});
app.post("/preflight", async (_req, reply) => {
  if (services.length || process.env.LIVE_TRADING_ENABLED === "true")
    return reply.code(409).send({ error: "Preflight requires standby mode" });
  const result = await signerPreflight(db);
  return reply.code(result.connected ? 200 : 503).send(result);
});
await app.listen({
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3001),
});
const stop = runLoops(db, services);
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await stop();
    for (const service of services)
      await heartbeat(
        db,
        service,
        false,
        "Service stopped; awaiting restart",
      ).catch(() => {});
    await app.close();
    await db.close();
    process.exit(0);
  });
console.log(
  "LOOPI background engine started. Trading remains subject to all readiness gates.",
);
