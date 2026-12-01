import "dotenv/config";
import { createPublicClient, http } from "viem";
import { openDb } from "../server/db";
import { loadManifest } from "../server/pons";
import { validD1Connection } from "../shared/d1-protocol";

const checks: { check: string; status: string }[] = [];
const record = (check: string, ok: boolean) =>
  checks.push({ check, status: ok ? "OK" : "MISSING / BLOCKED" });
let originValid = false;
try {
  const u = new URL(process.env.APP_ORIGIN || "");
  originValid =
    u.origin === process.env.APP_ORIGIN &&
    u.protocol === "https:" &&
    !u.hostname.endsWith("example.com");
} catch {
  /* No credentials or URLs in output. */
}
record("Canonical HTTPS origin", originValid);
record(
  "Durable D1 or PostgreSQL",
  validD1Connection(process.env) || Boolean(process.env.DATABASE_URL),
);
record(
  "Private database transport",
  validD1Connection(process.env) || process.env.DATABASE_TLS === "verify-full",
);
record("Production RPC", Boolean(process.env.PONS_RPC_URL));
record(
  "Verified PONS start block",
  /^\d+$/.test(process.env.PONS_START_BLOCK || ""),
);
record("Structurally valid deployment manifest", Boolean(await loadManifest()));
if (process.argv.includes("--online")) {
  if (process.env.DATABASE_URL && process.env.DATABASE_TLS === "verify-full") {
    let db;
    try {
      db = await openDb();
      await db.query("SELECT 1");
      record("PostgreSQL connection (read-only)", true);
    } catch {
      record("PostgreSQL connection (read-only)", false);
    } finally {
      await db?.close();
    }
  }
  if (process.env.PONS_RPC_URL) {
    try {
      const rpc = createPublicClient({
        transport: http(process.env.PONS_RPC_URL, {
          timeout: 10000,
          retryCount: 0,
        }),
      });
      record("RPC chain ID is 4663", (await rpc.getChainId()) === 4663);
    } catch {
      record("RPC chain ID is 4663", false);
    }
  }
}
console.table(checks);
console.log(
  "No writes, migrations, signatures or transactions performed. Cloudflare first release has live signing hard-disabled. Account access, billing, Docker build and deployed container recovery must be checked separately.",
);
if (checks.some((c) => c.status !== "OK")) process.exitCode = 1;
