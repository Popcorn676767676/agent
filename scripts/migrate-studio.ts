import { readFile, writeFile } from "node:fs/promises";
import { openDb } from "../server/db";
import { importStudio } from "../server/studio-import";

// Export is produced from the frozen D1 studio by the documented CLI operation.
// This imports profiles/history only, never sessions or financial authorization.
let stage = "read-export";
let db: Awaited<ReturnType<typeof openDb>> | undefined;
try {
  const data = JSON.parse(
    await readFile("artifacts/studio-export.json", "utf8"),
  );
  const connection = (
    await readFile("secrets/neon-direct-database-url.txt", "utf8")
  ).trim();
  process.env.DATABASE_TLS = "verify-full";
  stage = "connect";
  db = await openDb(connection);
  stage = "validate-and-import";
  const report = await importStudio(db, data, process.argv.includes("--apply"));
  await writeFile(
    "artifacts/studio-import-report.json",
    JSON.stringify(
      { observedAt: new Date().toISOString(), ...report },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(report));
} catch {
  console.error(
    `Studio migration stopped at ${stage}. No partial import was committed; source data was not printed.`,
  );
  process.exitCode = 1;
} finally {
  await db?.close();
}
