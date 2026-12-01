import { d1Request, type D1Reply } from "../shared/d1-protocol";
import { signerAuthorized } from "./private-signer";
import type { D1Database } from "@cloudflare/workers-types";

export interface DatabaseEnv {
  DB: D1Database;
  D1_AUTH_TOKEN?: string;
}
// This Worker has no public route. All credentials and SQL stay on service bindings.
// Every application mutation increments a single revision in the same D1 batch.
// A checked transaction either commits all statements or none of them.
export async function databaseRequest(request: Request, env: DatabaseEnv) {
  if (!(await signerAuthorized(request, env.D1_AUTH_TOKEN)))
    return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST" || new URL(request.url).pathname !== "/query")
    return new Response("Not found", { status: 404 });
  const raw = await request.text();
  if (raw.length > 3000000)
    return new Response("Request too large", { status: 413 });
  let input;
  try {
    input = d1Request.parse(JSON.parse(raw));
  } catch {
    return new Response("Invalid database operation", { status: 400 });
  }
  const statements = input.op === "read" ? [input.statement] : input.statements;
  if (input.op === "commit" && input.checkpoint) {
    // A checkpoint-scoped commit may ONLY modify its matching index tables.
    // Wallet, agent and financial transactions retain the global revision guard.
    const prefix = input.checkpoint.table === "recording_checkpoints" ? "recording_" : input.checkpoint.table === "live_checkpoints" ? "live_" : "";
    const allowed = new RegExp(
      `^\\s*(?:INSERT INTO|UPDATE|DELETE FROM)\\s+${prefix}(?:chain_blocks|chain_events|transfers|markets|checkpoints)\\b`,
      "i",
    );
    if (input.revision !== null || statements.some((s) => !allowed.test(s.sql)))
      return new Response("Invalid index checkpoint transaction", {
        status: 400,
      });
  }
  for (const statement of statements) {
    if (
      /;|--|\/\*|\b(?:pragma|attach|detach|_loopi_revision|_loopi_guard)\b/i.test(
        statement.sql,
      ) ||
      !(
        input.op === "read"
          ? /^\s*SELECT\b/i
          : /^\s*(?:INSERT|UPDATE|DELETE)\b/i
      ).test(statement.sql)
    )
      return new Response("Unsupported database statement", { status: 400 });
  }
  const db = env.DB.withSession("first-primary");
  const prepared = statements.map((s) => db.prepare(s.sql).bind(...s.params));
  const revision = db.prepare(
    "SELECT revision FROM _loopi_revision WHERE id=1",
  );
  try {
    let results;
    if (input.op === "read") {
      results = await db.batch<Record<string, any>>([revision, ...prepared]);
      return Response.json({
        revision: Number(results[0].results[0].revision),
        results: results.slice(1).map((r) => r.results),
      } satisfies D1Reply);
    }
    // The CHECK constraint aborts the WHOLE batch when the read revision is stale.
    const guard = db
      .prepare(
        "INSERT INTO _loopi_guard(ok) VALUES(CASE WHEN ? IS NULL OR (SELECT revision FROM _loopi_revision WHERE id=1)=? THEN 1 ELSE 0 END)",
      )
      .bind(input.revision, input.revision);
    results = await db.batch<Record<string, any>>([
      guard,
      ...(input.checkpoint
        ? [
            db
              .prepare(
                input.checkpoint.number === null
                  ? `INSERT INTO _loopi_guard(ok) VALUES(CASE WHEN NOT EXISTS(SELECT 1 FROM ${input.checkpoint.table} WHERE name='pons') THEN 1 ELSE 0 END)`
                  : `INSERT INTO _loopi_guard(ok) VALUES(CASE WHEN EXISTS(SELECT 1 FROM ${input.checkpoint.table} WHERE name='pons' AND block_number=? AND block_hash=?) THEN 1 ELSE 0 END)`,
              )
              .bind(
                ...(input.checkpoint.number === null
                  ? []
                  : [input.checkpoint.number, input.checkpoint.hash]),
              ),
          ]
        : []),
      db.prepare("DELETE FROM _loopi_guard"),
      ...prepared,
      ...(prepared.length
        ? [
            db.prepare(
              "UPDATE _loopi_revision SET revision=revision+1 WHERE id=1",
            ),
          ]
        : []),
      revision,
    ]);
    return Response.json({
      revision: Number(results.at(-1)!.results[0].revision),
      results: results
        .slice(
          input.checkpoint ? 3 : 2,
          (input.checkpoint ? 3 : 2) + prepared.length,
        )
        .map((r) => r.results),
    } satisfies D1Reply);
  } catch (error) {
    const conflict = String(error).includes("CHECK constraint failed");
    return Response.json(
      {
        error: conflict
          ? "Database revision changed"
          : "Database operation failed",
      },
      { status: conflict ? 409 : 503 },
    );
  }
}
export default { fetch: databaseRequest };
