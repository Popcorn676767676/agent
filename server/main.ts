import "./environment";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import staticPlugin from "@fastify/static";
import { openDb, migrate } from "./db";
import { createApp } from "./api";
import { runLoops } from "./runtime";
import { loadManifest } from "./pons";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
const db = await openDb(undefined, ".data/runloom");
await migrate(db);
const app = await createApp(db);
if (existsSync("dist/index.html")) {
  await app.register(staticPlugin, { root: resolve("dist") });
  app.setNotFoundHandler((req, reply) =>
    req.url.startsWith("/api")
      ? reply.code(404).send({ error: "Endpoint not found" })
      : reply.sendFile("index.html"),
  );
}
try {
  await app.listen({
    host: process.env.HOST || "127.0.0.1",
    port: Number(process.env.PORT || 3001),
  });
} catch (error) {
  await app.close();
  await db.close();
  throw error;
}
const stop =
  process.env.BACKGROUND_ENABLED === "false" ||
  (await loadManifest())?.chainId !== ELYSIUM_CHAIN_ID ||
  !process.env.PONS_RPC_URL ||
  process.env.DATABASE_URL ||
  process.env.DB_BACKEND === "d1"
    ? async () => {}
    : runLoops(db);
console.log(
  "Runloom API · signing requires a verified Elysium deployment",
);
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await stop();
    await app.close();
    await db.close();
    process.exit(0);
  });
