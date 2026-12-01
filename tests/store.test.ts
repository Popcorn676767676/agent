import { it, expect } from "vitest";
import { openDb, migrate } from "../server/db";
import { createAgent } from "../server/agent-store";
import { config } from "./fixtures";
it("concurrent duplicate create requests produce one owner relationship and one job", async () => {
  const db = await openDb();
  await migrate(db);
  const body = {
    profile: { name: "Milo", description: "", avatar: "lime" },
    config: config(),
  };
  const [a, b] = await Promise.all([
    createAgent(db, "owner", body, "same-request"),
    createAgent(db, "owner", body, "same-request"),
  ]);
  expect(a.id).toBe(b.id);
  expect((await db.query("SELECT * FROM agents")).rows).toHaveLength(1);
  expect((await db.query("SELECT * FROM jobs")).rows).toHaveLength(1);
  await expect(
    createAgent(
      db,
      "owner",
      { ...body, profile: { ...body.profile, name: "Changed" } },
      "same-request",
    ),
  ).rejects.toThrow("different settings");
  await db.close();
});
