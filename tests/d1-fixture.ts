import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile } from "node:fs/promises";
import type { D1Database } from "@cloudflare/workers-types";
import { databaseRequest } from "../cloudflare/d1-service";
import { openD1, D1Conflict } from "../server/d1-db";
import type { D1Transport } from "../server/d1-db";
import type { D1Reply } from "../shared/d1-protocol";

export async function d1Fixture() {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response('ok') } }",
      compatibilityDate: "2026-10-18",
      d1Databases: ["DB"],
    }),
  );
  const binding = await mf.getD1Database("DB");
  const sql =
    (await readFile("cloudflare/d1-execution/0001_execution.sql", "utf8")) +
    "\n" +
    (await readFile("cloudflare/d1-execution/0002_live_markets.sql", "utf8")) +
    "\n" +
    (await readFile(
      "cloudflare/d1-execution/0003_alert_resolution.sql",
      "utf8",
    )) +
    "\n" +
    (await readFile(
      "cloudflare/d1-execution/0004_index_pool_cache.sql",
      "utf8",
    )) + "\n" + (await readFile("cloudflare/d1-execution/0005_early_access.sql", "utf8")) + "\n" + (await readFile("cloudflare/d1-execution/0006_recording_markets.sql", "utf8"));
  await binding.batch(
    sql
      .split(";")
      .filter((s) => s.trim())
      .map((s) => binding.prepare(s)),
  );
  const env = {
    DB: binding as unknown as D1Database,
    D1_AUTH_TOKEN: "d1-test-token-" + "x".repeat(40),
  };
  const transport: D1Transport = async (input) => {
    const response = await databaseRequest(
      new Request("http://loopi-db.internal/query", {
        method: "POST",
        headers: { authorization: `Bearer ${env.D1_AUTH_TOKEN}` },
        body: JSON.stringify(input),
      }),
      env,
    );
    if (response.status === 409) throw new D1Conflict();
    if (!response.ok) throw new Error(`D1 fixture failed: ${response.status}`);
    return (await response.json()) as D1Reply;
  };
  const db = openD1(transport);
  db.close = () => mf.dispose();
  return { db, binding, env, transport };
}
