import "dotenv/config";
import { openDb, migrate } from "../server/db";
const db = await openDb();
await migrate(db);
await db.close();
console.log("Database migrations applied.");
