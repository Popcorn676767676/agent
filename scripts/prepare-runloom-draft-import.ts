import { readFile, readdir, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type { DB } from "../server/db";
import { importStudio } from "../server/studio-import";

const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw new Error("Usage: prepare-runloom-draft-import <studio export.json> <D1 import.sql>");
const schema = "cloudflare/d1-execution";
const staging = new DatabaseSync(":memory:");
const statements: string[] = [];
const db: DB = {
  kind: "d1",
  async query<T>(sql: string, params: unknown[] = []) {
    const query = sql.replace(/\s+FOR UPDATE$/i, "").replace(/\$(\d+)/g, (_, index) => {
      const value = params[Number(index) - 1];
      if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
      if (typeof value === "string") return `CAST(X'${Buffer.from(value).toString("hex")}' AS TEXT)`;
      if (value === null) return "NULL";
      throw new Error("Unexpected studio import SQL parameter");
    });
    if (/^SELECT /i.test(query)) return { rows: staging.prepare(query).all() as T[] };
    staging.exec(query);
    statements.push(query);
    return { rows: [] };
  },
  async transaction(run) {
    staging.exec("BEGIN");
    try {
      const result = await run(db);
      staging.exec("COMMIT");
      return result;
    } catch (error) {
      staging.exec("ROLLBACK");
      throw error;
    }
  },
  async close() { staging.close(); },
};
try {
  for (const file of (await readdir(schema)).filter((file) => file.endsWith(".sql")).sort())
    staging.exec(await readFile(`${schema}/${file}`, "utf8"));
  const report = await importStudio(db, JSON.parse((await readFile(input, "utf8")).replace(/^\uFEFF/, "")), true);
  if (statements.length) statements.push("UPDATE _loopi_revision SET revision=revision+1 WHERE id=1");
  await writeFile(output, statements.map((statement) => statement + ";\n").join(""));
  console.log(`Validated ${report.sourceAgents} saved drafts and generated ${statements.length} D1 statements.`);
} finally {
  await db.close();
}
