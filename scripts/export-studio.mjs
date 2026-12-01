import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
// Read-only export of configurations, not authentication or financial state.
const origin = "https://loopi-studio.loopi-agent-studio.workers.dev";
async function assertFrozen() {
  const response = await fetch(origin + "/api/auth/challenge", {
    method: "POST",
    redirect: "error",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10000),
  });
  if (
    response.status !== 503 ||
    (await response.json()).code !== "STUDIO_MAINTENANCE"
  )
    throw new Error("Source must be frozen before export");
}
try {
  await assertFrozen();
  const fields = [
    "id",
    "owner",
    "profile",
    "config",
    "config_hash",
    "request_key",
    "request_digest",
    "version",
    "status",
    "wallet",
    "created_at",
    "updated_at",
    "last_data_at",
    "error",
  ];
  const history = ["agent_id", "version", "config", "hash", "approved_at"];
  const object = (names) =>
    "json_object(" + names.map((name) => `'${name}',${name}`).join(",") + ")";
  const sql = `SELECT json_object('schema','loopi-studio-export-v1','agents',json((SELECT json_group_array(${object(fields)}) FROM agents)),'configurations',json((SELECT json_group_array(${object(history)}) FROM configurations))) AS export`;
  const result = spawnSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "d1",
      "execute",
      "loopi-studio",
      "--remote",
      "--config",
      "wrangler.free.jsonc",
      "--json",
      "--command",
      sql,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120000,
    },
  );
  if (result.status !== 0) throw new Error("D1 export failed");
  const parsed = JSON.parse(result.stdout);
  if (
    parsed.length !== 1 ||
    !parsed[0].success ||
    parsed[0].results.length !== 1
  )
    throw new Error("Unexpected export structure");
  const data = JSON.parse(parsed[0].results[0].export);
  await assertFrozen();
  const contents = JSON.stringify(data, null, 2);
  fs.mkdirSync("artifacts", { recursive: true });
  const backup = "artifacts/studio-export-" + Date.now() + ".json";
  fs.writeFileSync(backup, contents, { flag: "wx" });
  fs.writeFileSync("artifacts/studio-export.json", contents);
  console.log(
    JSON.stringify({
      backup,
      agents: data.agents.length,
      configurations: data.configurations.length,
      sha256: createHash("sha256").update(contents).digest("hex"),
      sessionsExported: false,
    }),
  );
} catch {
  console.error(
    "Studio export failed or source is not frozen. No credentials or source data printed.",
  );
  process.exitCode = 1;
}
