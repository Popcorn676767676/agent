import { readFile, mkdir, writeFile } from "node:fs/promises";
import { openDb, migrate, type DB } from "../server/db";
import pg from "pg";

// Uses only the application DB credential supplied by the owner, never Neon account access.
let db: DB | undefined;
let stage = "validate-connection-file";
try {
  const raw = (await readFile("secrets/neon-database-url.txt", "utf8")).trim();
  const url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname.endsWith(".neon.tech") ||
    !url.username ||
    !url.password ||
    url.pathname === "/"
  )
    throw new Error();
  // Neon documents the pooled hostname as the same endpoint with a -pooler suffix.
  // Use its direct endpoint for transaction-scoped advisory migration locks.
  const endpoint = url.hostname.split(".")[0];
  if (endpoint.startsWith("ep-") && endpoint.endsWith("-pooler"))
    url.hostname = url.hostname.replace("-pooler.", ".");
  {
    process.env.DATABASE_TLS = "verify-full";
    process.env.LIVE_TRADING_ENABLED = "false";
    stage = "connect-and-verify-tls";
    // Neon terminates client TLS at its proxy, so pg_stat_ssl on the backend
    // does not attest the client connection. Inspect the verified TLS socket.
    const tlsUrl = new URL(url);
    for (const name of [
      "ssl",
      "sslmode",
      "sslcert",
      "sslkey",
      "sslrootcert",
      "sslnegotiation",
      "uselibpqcompat",
    ])
      tlsUrl.searchParams.delete(name);
    const probe = new pg.Client({
      connectionString: tlsUrl.toString(),
      ssl: { rejectUnauthorized: true },
      connectionTimeoutMillis: 10000,
    });
    try {
      await probe.connect();
      const socket = (probe as any).connection.stream;
      stage = "assert-encrypted-session";
      if (!socket.encrypted || !socket.authorized) throw new Error();
      await probe.query("SELECT 1");
    } finally {
      await probe.end();
    }
    db = await openDb(url.toString());
    stage = "read-server-version";
    const version = (await db.query("SHOW server_version_num")).rows[0]
      .server_version_num;
    const prior = (
      await db.query(
        "SELECT tablename FROM pg_tables WHERE schemaname='public'",
      )
    ).rows.map((r) => r.tablename);
    if (prior.length && !prior.includes("migrations")) {
      stage = "database-is-not-empty-use-dedicated-loopi-database";
      throw new Error();
    }
    const apply = process.argv.includes("--apply");
    if (apply) {
      stage = "apply-loopi-migrations";
      await migrate(db);
      // Repeat concurrently to exercise the real PostgreSQL migration lock and idempotency.
      await Promise.all([migrate(db), migrate(db)]);
      stage = "verify-loopi-schema";
      const migrations = (
        await db.query("SELECT id FROM migrations ORDER BY id")
      ).rows.map((r) => r.id);
      if (
        JSON.stringify(migrations) !==
        JSON.stringify(["001", "002", "003", "004", "005"])
      )
        throw new Error();
      for (const table of [
        "agents",
        "configurations",
        "jobs",
        "transactions",
        "fills",
        "signer_requests",
        "service_alerts",
      ])
        await db.query(`SELECT 1 FROM ${table} LIMIT 0`);
      stage = "verify-transaction-rollback";
      const sentinel = new Error("expected rollback");
      try {
        await db.transaction(async (tx) => {
          await tx.query(
            "CREATE TEMP TABLE loopi_setup_rollback(value INTEGER) ON COMMIT DROP",
          );
          await tx.query("INSERT INTO loopi_setup_rollback VALUES(1)");
          const result = await tx.query(
            "SELECT count(*)::integer AS count FROM loopi_setup_rollback",
          );
          if (result.rows[0].count !== 1) throw new Error();
          throw sentinel;
        });
      } catch (error) {
        if (error !== sentinel) throw error;
      }
      const temp = await db.query(
        "SELECT count(*)::integer AS count FROM pg_class WHERE relname='loopi_setup_rollback'",
      );
      if (temp.rows[0].count !== 0) throw new Error();
      const report = {
        observedAt: new Date().toISOString(),
        database: "Neon PostgreSQL",
        tlsVerified: true,
        serverVersionNumber: version,
        migrations,
        concurrentMigrationsPassed: true,
        transactionRollbackPassed: true,
        productionRecoveryCertified: false,
        tradingEnabled: false,
        accountCliUsed: false,
      };
      await mkdir("artifacts", { recursive: true });
      await writeFile(
        "artifacts/neon-setup.json",
        JSON.stringify(report, null, 2),
      );
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        JSON.stringify({
          connected: true,
          tlsVerified: true,
          serverVersionNumber: version,
          schemaChanges: false,
        }),
      );
    }
  }
} catch (error) {
  // Raw database errors can contain credentials, usernames or connection URLs.
  const code = (error as any)?.code;
  const safeCode =
    typeof code === "string" && /^[A-Z0-9_]{3,60}$/.test(code)
      ? code
      : "UNCLASSIFIED";
  const message = String((error as any)?.message || "").toLowerCase();
  const category = message.includes("password authentication failed")
    ? "authentication-rejected"
    : message.includes("terminated")
      ? "connection-terminated"
      : message.includes("timeout")
        ? "timeout"
        : message.includes("certificate")
          ? "certificate-verification"
          : message.includes("sasl") || message.includes("scram")
            ? "authentication-handshake"
            : "other";
  console.error(
    `Neon setup failed at ${stage} (${safeCode}, ${category}). Connection details were not printed.`,
  );
  process.exitCode = 1;
} finally {
  await db?.close();
}
