import { expect, it } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, migrate, heartbeat } from "../server/db";

it("exclusively locks a persistent database and preserves committed state across reopen", async () => {
  const root = await mkdtemp(join(tmpdir(), "loopi-persistence-"));
  const directory = join(root, "postgres");
  try {
    const first = await openDb(undefined, directory);
    await migrate(first);
    await heartbeat(first, "test-worker", false, "RPC unavailable");
    await heartbeat(first, "test-worker", false, "RPC unavailable");
    await expect(openDb(undefined, directory)).rejects.toThrow(
      "Embedded database is locked",
    );
    expect(
      JSON.parse(await readFile(`${directory}.loopi.lock`, "utf8")).pid,
    ).toBe(process.pid);
    await first.close();
    const second = await openDb(undefined, directory);
    expect(
      (await second.query("SELECT * FROM service_alerts")).rows,
    ).toHaveLength(1);
    await heartbeat(second, "test-worker", true, "Recovered");
    expect(
      (await second.query("SELECT resolved FROM service_alerts")).rows[0]
        .resolved,
    ).toBe(true);
    await second.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
