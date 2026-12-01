// Local-only preview: an isolated database and no trading/background services.
export {};
// Do not load production credentials or .env files into this process.
for (const name of ["DATABASE_URL", "DB_BACKEND", "PONS_RPC_URL", "PONS_INDEX_RPC_URL", "SIGNER_URL", "SIGNER_AUTH_TOKEN", "AGENT_BUNDLER_URL", "VERIFIED_MANIFEST_JSON", "VERIFIED_MANIFEST_PATH", "OPERATOR_KEY_FILE"])
  delete process.env[name];
process.env.LIVE_TRADING_ENABLED = "false";
process.env.BACKGROUND_ENABLED = "false";
const { openDb, migrate } = await import("../server/db");
const { createApp } = await import("../server/api");
const { createServer } = await import("vite");
const db = await openDb("", ".data/runloom-preview");
await migrate(db);
const app = await createApp(db, "http://127.0.0.1:5175");
const vite = await createServer({ server: { host: "127.0.0.1", port: 5175, strictPort: true, proxy: { "/api": "http://127.0.0.1:3005" } } });
try { await app.listen({ host: "127.0.0.1", port: 3005 }); await vite.listen(); }
catch (error) { await vite.close(); await app.close(); await db.close(); throw error; }
console.log("Runloom: http://127.0.0.1:5175/\nAgent studio: http://127.0.0.1:5175/agentstudio\nThis preview uses a separate local database with live trading disabled.");
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => { if (stopping) return; stopping = true; await vite.close(); await app.close(); await db.close(); process.exit(0); });
