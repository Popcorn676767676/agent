import type { DB } from "./db";
import {
  D1_ORIGIN,
  type D1Request,
  type D1Reply,
  type D1Statement,
  validD1Connection,
} from "../shared/d1-protocol";

export class D1Conflict extends Error {
  constructor() {
    super("Concurrent database update; retry with current state");
  }
}
const jsonColumns = new Set([
  "profile",
  "config",
  "intent",
  "receipt",
  "snapshot",
  "topics",
]);
const boolColumns = new Set(["used", "ok", "supported", "resolved"]);
function decode(rows: Record<string, any>[]) {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value === null
          ? null
          : jsonColumns.has(key) && typeof value === "string"
            ? JSON.parse(value)
            : boolColumns.has(key)
              ? Boolean(value)
              : value,
      ]),
    ),
  );
}
const nowSql = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
// Limited compatibility for the application's reviewed SQL, not a general PG emulator.
// Amount columns are TEXT; financial sums are calculated using BigInt below.
export function d1Sql(sql: string, params: any[] = []): D1Statement {
  const bindings: (string | number | null)[] = [];
  let result = sql
    .trim()
    .replace(/\s+FOR UPDATE(?: OF [a-z,]+)?(?: SKIP LOCKED)?/gi, "")
    .replace(
      /now\(\)\s*([+-])\s*interval '(\d+) (seconds?|minutes?)'/gi,
      (_, sign, n, unit) =>
        `strftime('%Y-%m-%dT%H:%M:%fZ','now','${sign}${n} ${unit}')`,
    )
    .replace(/now\(\)/gi, nowSql)
    .replace(
      /\(receipt->>'blockNumber'\)::numeric/g,
      "CAST(json_extract(receipt,'$.blockNumber') AS INTEGER)",
    )
    .replace(/::int\b/g, "");
  // Placeholder matching must not rewrite string literals.
  result = result.replace(/'(?:''|[^'])*'|\$(\d+)/g, (match, n) => {
    if (!n) return match;
    const value = params[Number(n) - 1];
    if (value === undefined) throw new Error("Missing SQL parameter");
    const normalized =
      value instanceof Date
        ? value.toISOString()
        : typeof value === "boolean"
          ? Number(value)
          : typeof value === "bigint"
            ? value.toString()
            : value;
    if (typeof normalized === "number" && !Number.isSafeInteger(normalized))
      throw new Error("Unsafe numeric database parameter");
    if (
      normalized !== null &&
      !["string", "number"].includes(typeof normalized)
    )
      throw new Error("Unsupported database parameter");
    // D1 binds JS numbers as doubles. String binding preserves integer text
    // exactly; SQLite INTEGER-affinity columns still store them as integers.
    bindings.push(
      typeof normalized === "number" ? normalized.toString() : normalized,
    );
    return "?";
  });
  if (
    /::|\b(?:sum|extract|date_trunc|pg_advisory_xact_lock)\s*\(/i.test(result)
  )
    throw new Error(
      "Unsupported D1 SQL; explicit repository operation required",
    );
  return { sql: result, params: bindings };
}

export type D1Transport = (request: D1Request) => Promise<D1Reply>;
export function remoteD1Transport(env: NodeJS.ProcessEnv, requestDatabase = fetch): D1Transport {
  if (!validD1Connection(env))
    throw new Error("Private D1 service connection is incomplete");
  return async (request) => {
    const response = await requestDatabase(D1_ORIGIN + "/query", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.D1_AUTH_TOKEN}`,
      },
      body: JSON.stringify(request),
    });
    if (response.status === 409) throw new D1Conflict();
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Private D1 database unavailable");
    }
    return (await response.json()) as D1Reply;
  };
}

export function openD1(transport: D1Transport): DB {
  async function read(
    sql: string,
    params: any[],
    state?: {
      revision?: number;
      pending: D1Statement[];
      checkpoint?: boolean;
      writeOnly?: boolean;
    },
  ) {
    if (state?.writeOnly)
      throw new Error("Read forbidden in an atomic write-only batch");
    if (state?.pending.length)
      throw new Error("D1 transactions require all reads before writes");
    const result = await transport({
      op: "read",
      statement: d1Sql(sql, params),
    });
    if (state && !state.checkpoint) {
      if (state.revision !== undefined && state.revision !== result.revision)
        throw new D1Conflict();
      state.revision = result.revision;
    }
    return decode(result.results[0]);
  }
  function wrap(state?: {
    revision?: number;
    pending: D1Statement[];
    checkpoint?: boolean;
    writeOnly?: boolean;
  }): DB {
    const query = async (sql: string, params: any[] = []): Promise<any> => {
      // The global revision guard replaces these two PG row-lock sentinels.
      if (
        /^(?:INSERT INTO heartbeats.*VALUES\('signer(?:-policy)?-lock'|SELECT service FROM heartbeats WHERE service='signer(?:-policy)?-lock')/.test(
          sql,
        )
      )
        return { rows: [] };
      if (
        /\bsum\(/i.test(sql) ||
        /extract\(epoch FROM max\(at\)\)/i.test(sql)
      ) {
        const daily = sql.includes("date_trunc");
        const since = new Date();
        since.setUTCHours(0, 0, 0, 0);
        const rows = await read(
          "SELECT * FROM fills WHERE agent_id=$1" +
            (daily ? " AND at >= $2" : ""),
          daily ? [params[0], since.toISOString()] : [params[0]],
          state,
        );
        const total = (key: string) =>
          rows.reduce((n, row) => n + BigInt(row[key] || 0), 0n).toString();
        const last = rows.length
          ? Math.max(...rows.map((row) => Date.parse(row.at))) / 1000
          : null;
        if (sql.includes("AS realized,"))
          return {
            rows: [
              {
                realized: total("realized_wei"),
                fees: total("fees_wei"),
                gas: total("gas_wei"),
              },
            ],
          };
        if (sql.includes("GROUP BY fee_asset")) {
          const groups = new Map<string | null, bigint>();
          for (const row of rows)
            groups.set(
              row.fee_asset,
              (groups.get(row.fee_asset) || 0n) + BigInt(row.fee_amount || 0),
            );
          return {
            rows: [...groups].map(([fee_asset, amount]) => ({
              fee_asset,
              amount: amount.toString(),
            })),
          };
        }
        if (sql.includes("AS spent,"))
          return {
            rows: [
              {
                spent: rows
                  .filter((r) => r.side === "buy")
                  .reduce((n, r) => n + BigInt(r.quote_wei), 0n)
                  .toString(),
                loss: rows
                  .reduce(
                    (n, r) =>
                      n +
                      (BigInt(r.realized_wei) < 0n
                        ? -BigInt(r.realized_wei)
                        : 0n),
                    0n,
                  )
                  .toString(),
                trades: rows.length,
                last,
              },
            ],
          };
        if (
          sql ===
          "SELECT extract(epoch FROM max(at)) AS last FROM fills WHERE agent_id=$1"
        )
          return { rows: [{ last }] };
        throw new Error("Unknown financial aggregate");
      }
      if (/^\s*SELECT\b/i.test(sql))
        return { rows: await read(sql, params, state) };
      const statement = d1Sql(sql, params);
      if (state) {
        if (/\bRETURNING\b/i.test(sql))
          throw new Error("Buffered mutation cannot return rows");
        state.pending.push(statement);
        if (state.pending.length > 400)
          throw new Error(
            "D1 atomic batch limit exceeded; checkpoint not advanced",
          );
        return { rows: [] };
      }
      const result = await transport({
        op: "commit",
        revision: null,
        statements: [statement],
      });
      return { rows: decode(result.results[0]) };
    };
    return {
      kind: "d1",
      query,
      transaction: async (fn, options) => {
        if (state) throw new Error("Nested D1 transactions are unsupported");
        // Only a definite revision conflict can be retried. Timeouts/transport
        // errors have ambiguous commit outcomes and are NEVER automatically retried.
        for (let attempt = 0; ; attempt++) {
          const tx = {
            revision: undefined as number | undefined,
            pending: [] as D1Statement[],
            checkpoint: !!options?.checkpoint,
            writeOnly: !!options?.writeOnly,
          };
          try {
            if (!options?.checkpoint && !options?.writeOnly)
              tx.revision = (
                await transport({
                  op: "read",
                  statement: { sql: "SELECT 1", params: [] },
                })
              ).revision;
            const result = await fn(wrap(tx));
            await transport({
              op: "commit",
              revision:
                options?.checkpoint || options?.writeOnly ? null : tx.revision!,
              ...(options?.checkpoint
                ? { checkpoint: options.checkpoint }
                : {}),
              statements: tx.pending,
            });
            return result;
          } catch (error) {
            if (
              !(error instanceof D1Conflict) ||
              options?.retry === false ||
              attempt >= 4
            )
              throw error;
            // Separate competing writers instead of immediately colliding
            // again. Same retry cap; only definite rollbacks reach this point.
            await new Promise((resolve) =>
              setTimeout(
                resolve,
                Math.floor((25 + Math.random() * 25) * 2 ** attempt),
              ),
            );
          }
        }
      },
      close: async () => {},
    };
  }
  return wrap();
}
