import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { readFile, mkdir, open, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { openD1, remoteD1Transport } from "./d1-db";
import type { IndexCheckpointGuard } from "../shared/d1-protocol";
export interface DB {
  kind?: "postgres" | "pglite" | "d1";
  query<T = Record<string, any>>(
    sql: string,
    params?: any[],
  ): Promise<{ rows: T[] }>;
  transaction<T>(
    fn: (db: DB) => Promise<T>,
    options?: {
      retry?: boolean;
      checkpoint?: IndexCheckpointGuard;
      writeOnly?: boolean;
    },
  ): Promise<T>;
  close(): Promise<void>;
}
export async function openDb(
  url = process.env.DATABASE_URL,
  localDirectory?: string,
): Promise<DB> {
  if (process.env.DB_BACKEND === "d1" && !url)
    return openD1(remoteD1Transport(process.env));
  if (url) {
    let connection: URL;
    try {
      connection = new URL(url);
      if (!["postgres:", "postgresql:"].includes(connection.protocol))
        throw new Error();
    } catch {
      throw new Error("Invalid PostgreSQL connection configuration");
    }
    const tls = process.env.DATABASE_TLS === "verify-full";
    if (tls)
      for (const key of [
        "ssl",
        "sslmode",
        "sslcert",
        "sslkey",
        "sslrootcert",
        "sslnegotiation",
        "uselibpqcompat",
      ])
        connection.searchParams.delete(key);
    const pool = new pg.Pool({
      connectionString: connection.toString(),
      max: 5,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
      statement_timeout: 30000,
      ...(tls
        ? {
            ssl: {
              rejectUnauthorized: true,
              ...(process.env.DATABASE_CA_FILE
                ? { ca: readFileSync(process.env.DATABASE_CA_FILE, "utf8") }
                : {}),
            },
          }
        : {}),
    });
    const wrap = (client: pg.Pool | pg.PoolClient): DB => ({
      kind: "postgres",
      query: async (sql, p = []) => ({
        rows: (await client.query(sql, p)).rows,
      }),
      transaction: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const result = await fn(wrap(c));
          await c.query("COMMIT");
          return result;
        } catch (e) {
          await c.query("ROLLBACK");
          throw e;
        } finally {
          c.release();
        }
      },
      close: () => pool.end(),
    });
    return wrap(pool);
  }
  const directory =
    localDirectory ??
    (process.env.NODE_ENV === "test" ? undefined : ".data/postgres");
  const lockPath = directory ? `${resolve(directory)}.loopi.lock` : undefined;
  let release = async () => {};
  if (lockPath) {
    await mkdir(dirname(lockPath), { recursive: true });
    // PGlite cannot share its filesystem across processes. Acquire before opening it.
    // Never automatically steal stale locks: PID reuse and races can destroy data.
    const lock = await open(lockPath, "wx").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST")
          throw new Error(
            `Embedded database is locked: ${lockPath}. Stop the owning process. After an unclean shutdown, verify no process uses this database before removing only the lock file.`,
          );
        throw error;
      },
    );
    await lock.writeFile(
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    );
    release = async () => {
      await lock.close();
      await unlink(lockPath);
    };
  }
  const db = new PGlite(directory);
  let closed = false;
  const wrap = (d: any): DB => ({
    kind: "pglite",
    query: async (sql, p = []) => d.query(sql, p),
    transaction: async (fn) => d.transaction((t: any) => fn(wrap(t))),
    close: async () => {
      if (closed) return;
      closed = true;
      await db.close();
      await release();
    },
  });
  try {
    await db.waitReady;
  } catch (error) {
    await release();
    throw error;
  }
  return wrap(db);
}
export async function migrate(db: DB) {
  if (db.kind === "d1") {
    if (process.env.MARKET_DATA_MODE === "recording-window" &&
        !(await db.query("SELECT id FROM migrations WHERE id='d1-006'")).rows.length)
      throw new Error("Apply the isolated recording market D1 migration before starting services");
    const schema = await db.query(
      "SELECT id FROM migrations WHERE id='d1-001'",
    );
    if (!schema.rows.length)
      throw new Error("Apply reviewed D1 schema before starting services");
    if (
      !(await db.query("SELECT id FROM migrations WHERE id='d1-003'")).rows
        .length
    )
      throw new Error(
        "Apply the service alert resolution D1 migration before starting services",
      );
    if (
      process.env.MARKET_DATA_MODE === "live-window" &&
      !(await db.query("SELECT id FROM migrations WHERE id='d1-002'")).rows
        .length
    )
      throw new Error(
        "Apply the live market D1 migration before starting services",
      );
    if (
      !(await db.query("SELECT id FROM migrations WHERE id='d1-004'")).rows
        .length
    )
      throw new Error(
        "Apply the index pool cache D1 migration before starting services",
      );
    return;
  }
  await db.transaction(async (tx) => {
    // One transaction/connection owns the migration lock across simultaneous startups.
    if (db.kind === "postgres")
      await tx.query("SELECT pg_advisory_xact_lock(4663, 20261018)");
    for (const file of [
      "001_initial.sql",
      "002_market_samples.sql",
      "003_signer_requests.sql",
      "004_alerts.sql",
      "005_telegram_delivery.sql",
      "006_live_markets.sql",
      "007_alert_resolution.sql",
      "008_index_pool_cache.sql",
      "009_early_access.sql",
      "010_recording_markets.sql",
    ]) {
      const sql = await readFile(
        new URL(`../db/${file}`, import.meta.url),
        "utf8",
      );
      for (const stmt of sql.split(";").filter((s) => s.trim()))
        await tx.query(stmt);
    }
  });
}
export const json = (v: unknown) =>
  JSON.stringify(v, (_, v) => (typeof v === "bigint" ? v.toString() : v));
export async function heartbeat(
  db: DB,
  service: string,
  ok: boolean,
  message: string,
) {
  await db.transaction(
    async (tx) => {
      // Evaluate the previous status inside the same atomic write batch. A
      // heartbeat must not fail because an unrelated market sample was inserted.
      if (!ok)
        await tx.query(
          "INSERT INTO service_alerts(service,message) SELECT $1,$2 WHERE NOT EXISTS(SELECT 1 FROM heartbeats WHERE service=$1 AND ok=false AND message=$2)",
          [service, message],
        );
      await tx.query(
        "INSERT INTO heartbeats(service,ok,message) VALUES($1,$2,$3) ON CONFLICT(service) DO UPDATE SET ok=$2,message=$3,updated_at=now()",
        [service, ok, message],
      );
      if (ok)
        await tx.query(
          "UPDATE service_alerts SET resolved=true,resolved_at=now() WHERE service=$1 AND resolved=false",
          [service],
        );
    },
    { writeOnly: true },
  );
}
