import "./environment";
import { openDb, migrate } from "./db";
import { runLoops } from "./runtime";
if (!process.env.DATABASE_URL && process.env.DB_BACKEND !== "d1")
  throw new Error(
    "Standalone worker requires PostgreSQL DATABASE_URL. Local PGlite workers run inside npm run dev.",
  );
const db = await openDb();
await migrate(db);
runLoops(db, ["worker"]);
