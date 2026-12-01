import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { openDb } from "../server/db";
import { canonical } from "../shared/canonical";

const tables = [
  "auth_nonces",
  "sessions",
  "agents",
  "configurations",
  "jobs",
  "decisions",
  "positions",
  "transactions",
  "fills",
  "checkpoints",
  "chain_blocks",
  "chain_events",
  "markets",
  "heartbeats",
  "market_samples",
  "transfers",
  "signer_requests",
  "create_requests",
  "service_alerts",
];
const jsonColumns = new Set([
  "profile",
  "config",
  "intent",
  "receipt",
  "snapshot",
  "topics",
]);
const commonIntegers = new Set([
  "version",
  "attempts",
  "log_index",
  "trades",
  "telegram_attempts",
  "block_number",
  "launched_at",
  "timestamp",
  "number",
]);
function normalize(table: string, row: Record<string, any>) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (value === null) return [key, null];
      if (value instanceof Date) return [key, value.toISOString()];
      if (jsonColumns.has(key))
        return [
          key,
          canonical(typeof value === "string" ? JSON.parse(value) : value),
        ];
      if (typeof value === "boolean") return [key, Number(value)];
      if (
        commonIntegers.has(key) ||
        (key === "id" && ["decisions", "service_alerts"].includes(table)) ||
        (key === "at" && ["transfers", "market_samples"].includes(table)) ||
        (key === "nonce" && table === "transactions")
      ) {
        const n = Number(value);
        if (!Number.isSafeInteger(n)) throw new Error("Unsafe numeric value");
        return [key, n];
      }
      return [key, value];
    }),
  );
}
const fingerprint = (data: Record<string, Record<string, any>[]>) =>
  createHash("sha256")
    .update(
      canonical(
        Object.fromEntries(
          tables.map((t) => [
            t,
            data[t].map((row) => canonical(normalize(t, row))).sort(),
          ]),
        ),
      ),
    )
    .digest("hex");
const quote = (value: unknown) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : "'" + String(value).replaceAll("'", "''") + "'";
function remote(args: string[]) {
  const result = spawnSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "d1",
      "execute",
      "loopi-execution",
      "--config",
      "wrangler.database.jsonc",
      "--remote",
      ...args,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 30 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    console.error(
      JSON.stringify({
        operation: "D1 CLI",
        exitCode: result.status,
        errorCode:
          (result.error as NodeJS.ErrnoException | undefined)?.code || null,
      }),
    );
    logKnownFailure(result.stderr);
    throw new Error("D1 operation failed; raw output withheld");
  }
  return result.stdout;
}
function logKnownFailure(message: string) {
  // Only known operational classifications, never SQL/user data or credentials.
  for (const term of [
    "no such table",
    "syntax error",
    "Authentication error",
    "fetch failed",
    "not found",
    "Unknown argument",
  ])
    if (message?.includes(term)) console.error(term);
}
async function frozen() {
  const response = await fetch(
    "https://loopi.loopi-agent-studio.workers.dev/api/auth/challenge",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (
    response.status !== 503 ||
    ((await response.json()) as any).code !== "DATABASE_MAINTENANCE"
  )
    throw new Error("Source must be frozen first");
}
let stage = "arguments";
try {
  const mode = process.argv[2];
  if (!["export", "apply", "verify"].includes(mode))
    throw new Error("Use export, apply or verify");
  await mkdir("artifacts", { recursive: true });
  await frozen();
  if (mode === "export") {
    stage = "source-snapshot";
    process.env.DATABASE_TLS = "verify-full";
    const db = await openDb(
      (await readFile("secrets/neon-direct-database-url.txt", "utf8")).trim(),
    );
    const data: Record<string, any[]> = {};
    try {
      await db.transaction(async (tx) => {
        await tx.query(
          "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        for (const table of tables)
          data[table] = (await tx.query(`SELECT * FROM ${table}`)).rows.map(
            (row) => normalize(table, row),
          );
      });
    } finally {
      await db.close();
    }
    if (
      data.agents.some((a) => a.wallet || a.status === "active") ||
      data.transactions.length ||
      data.positions.length ||
      data.signer_requests.length
    )
      throw new Error("Financial state requires a separate reviewed migration");
    await frozen();
    const exportData = {
      schema: "loopi-d1-migration-v1",
      observedAt: new Date().toISOString(),
      fingerprint: fingerprint(data),
      data,
    };
    await writeFile(
      `artifacts/neon-backup-${Date.now()}.json`,
      JSON.stringify(exportData),
    );
    await writeFile("artifacts/neon-to-d1.json", JSON.stringify(exportData));
    console.log(
      JSON.stringify({
        exported: true,
        fingerprint: exportData.fingerprint,
        counts: Object.fromEntries(tables.map((t) => [t, data[t].length])),
      }),
    );
  } else {
    stage = "validate-export";
    const exported = JSON.parse(
      await readFile("artifacts/neon-to-d1.json", "utf8"),
    );
    if (
      exported.schema !== "loopi-d1-migration-v1" ||
      exported.fingerprint !== fingerprint(exported.data)
    )
      throw new Error("Backup validation failed");
    if (mode === "apply") {
      stage = "check-empty-target";
      const counts = JSON.parse(
        remote([
          "--json",
          "--command",
          tables
            .map((t) => `SELECT '${t}' AS name,count(*) AS count FROM ${t}`)
            .join("; "),
        ]),
      ).flatMap((result: any) => result.results);
      if (counts.some((r: any) => r.count !== 0))
        throw new Error("Target is not empty; refusing overwrite");
      const statements: string[] = [];
      for (const table of tables)
        for (const row of exported.data[table]) {
          const columns = Object.keys(row);
          if (columns.some((c) => !/^[a-z_]+$/.test(c)))
            throw new Error("Invalid column");
          statements.push(
            `INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map((c) => quote(row[c])).join(",")});`,
          );
        }
      statements.push(
        "UPDATE _loopi_revision SET revision=revision+1 WHERE id=1;",
      );
      await writeFile("artifacts/neon-to-d1.sql", statements.join("\n"));
      stage = "import-into-unused-target";
      remote(["--file", "artifacts/neon-to-d1.sql"]);
    }
    stage = "verify-every-row";
    const actual: Record<string, any[]> = {};
    for (const table of tables)
      actual[table] = JSON.parse(
        remote(["--json", "--command", `SELECT * FROM ${table}`]),
      )[0].results;
    if (fingerprint(actual) !== exported.fingerprint)
      throw new Error("Destination data differs; do not cut over");
    await frozen();
    const report = {
      observedAt: new Date().toISOString(),
      verified: true,
      fingerprint: exported.fingerprint,
      counts: Object.fromEntries(tables.map((t) => [t, actual[t].length])),
      financialTransactions: 0,
    };
    await writeFile(
      "artifacts/d1-migration-report.json",
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
  }
} catch {
  console.error(
    `D1 migration stopped at ${stage}. Source not modified; credentials and user rows withheld. Keep migration mode enabled until verified or roll back routing to the unchanged source.`,
  );
  process.exitCode = 1;
}
