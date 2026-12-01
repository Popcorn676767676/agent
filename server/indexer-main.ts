import "./environment";
import { openDb, migrate } from "./db";
import { runLoops } from "./runtime";
if (!process.env.DATABASE_URL && process.env.DB_BACKEND !== "d1")
  throw new Error(
    "Standalone indexer requires PostgreSQL DATABASE_URL. Local PGlite indexer runs inside npm run dev.",
  );
const db = await openDb();
await migrate(db);
runLoops(db, ["indexer"]);
