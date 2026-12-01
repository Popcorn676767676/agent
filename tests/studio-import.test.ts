import { beforeEach, afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { keccak256, toHex } from "viem";
import { openDb, migrate, type DB } from "../server/db";
import { importStudio } from "../server/studio-import";
import { canonical } from "../shared/canonical";
import { DEFAULT_CONFIG } from "../shared/config";
import { studioCutover } from "../cloudflare/studio-cutover";
let db: DB;
const hash = (v: unknown) => keccak256(toHex(canonical(v)));
function fixture() {
  const id = randomUUID(),
    owner = "0x0000000000000000000000000000000000000001";
  const profile = {
    name: "Owned agent",
    description: "Owner metadata",
    avatar: "lime",
  };
  const config = { ...DEFAULT_CONFIG },
    next = { ...config, maxPositions: 4 };
  const date = "2026-10-18T10:00:00.000Z";
  return {
    schema: "loopi-studio-export-v1",
    agents: [
      {
        id,
        owner,
        profile: JSON.stringify(profile),
        config: JSON.stringify(next),
        config_hash: hash(next),
        request_key: randomUUID(),
        request_digest: hash({ profile, config }),
        version: 2,
        status: "awaiting authorization",
        wallet: null,
        created_at: date,
        updated_at: date,
        last_data_at: null,
        error: null,
      },
    ],
    configurations: [
      {
        agent_id: id,
        version: 1,
        config: JSON.stringify(config),
        hash: hash(config),
        approved_at: date,
      },
      {
        agent_id: id,
        version: 2,
        config: JSON.stringify(next),
        hash: hash(next),
        approved_at: date,
      },
    ],
  };
}
beforeEach(async () => {
  db = await openDb();
  await migrate(db);
});
afterEach(async () => {
  await db.close();
});
it("rolls back a full dry run, then preserves ownership and history on an idempotent import", async () => {
  const source = fixture();
  expect(await importStudio(db, source)).toMatchObject({
    inserted: 1,
    applied: false,
  });
  expect((await db.query("SELECT * FROM agents")).rows).toHaveLength(0);
  expect(await importStudio(db, source, true)).toMatchObject({
    inserted: 1,
    existing: 0,
    liveAgentsCreated: 0,
  });
  expect(await importStudio(db, source, true)).toMatchObject({
    inserted: 0,
    existing: 1,
  });
  const agent = (await db.query("SELECT * FROM agents")).rows[0];
  expect(agent).toMatchObject({
    id: source.agents[0].id,
    owner: source.agents[0].owner,
    version: 2,
    status: "awaiting authorization",
    wallet: null,
  });
  expect((await db.query("SELECT * FROM configurations")).rows).toHaveLength(2);
  expect((await db.query("SELECT * FROM jobs")).rows).toHaveLength(1);
  expect((await db.query("SELECT * FROM sessions")).rows).toHaveLength(0);
  expect((await db.query("SELECT * FROM transactions")).rows).toHaveLength(0);
});
it("rejects changed fingerprints, incomplete histories and on-chain wallets before writing", async () => {
  const source = fixture();
  for (const change of [
    (data: any) => {
      data.agents[0].config_hash = "0x" + "0".repeat(64);
    },
    (data: any) => {
      data.configurations.pop();
    },
    (data: any) => {
      data.agents[0].wallet = source.agents[0].owner;
    },
    (data: any) => {
      data.agents[0].status = "active";
    },
    (data: any) => {
      data.configurations[0].config = JSON.stringify({
        ...DEFAULT_CONFIG,
        maxPositions: 7,
      });
    },
  ]) {
    const copy = structuredClone(source);
    change(copy);
    await expect(importStudio(db, copy, true)).rejects.toThrow();
  }
  expect((await db.query("SELECT * FROM agents")).rows).toHaveLength(0);
});
it("never overwrites a target collision and rolls back other agents in that batch", async () => {
  const source = fixture();
  await importStudio(db, source, true);
  await db.query("UPDATE agents SET owner=$1", [
    "0x0000000000000000000000000000000000000002",
  ]);
  const extra = fixture();
  await expect(
    importStudio(
      db,
      {
        ...source,
        agents: [...extra.agents, ...source.agents],
        configurations: [...extra.configurations, ...source.configurations],
      },
      true,
    ),
  ).rejects.toThrow("Target collision");
  expect((await db.query("SELECT * FROM agents")).rows).toHaveLength(1);
});
it("freezes writes and moves navigation without forwarding cookies or query strings", async () => {
  const request = (path: string, method = "GET") =>
    new Request("https://old.test" + path, {
      method,
      headers: { cookie: "private" },
    });
  expect(studioCutover(request("/api/agents", "POST"), "freeze")?.status).toBe(
    503,
  );
  expect(studioCutover(request("/api/agents"), "freeze")).toBeNull();
  expect(
    studioCutover(request("/api/agents", "POST"), "redirect")?.status,
  ).toBe(409);
  expect(
    studioCutover(request("/api/session"), "redirect")?.headers.get("location"),
  ).toBeNull();
  const redirect = studioCutover(request("/agents?secret=value"), "redirect")!;
  expect(redirect.status).toBe(200);
  const html = await redirect.text();
  expect(html).toContain("Download browser draft");
  expect(html).toContain("https://loopi.loopi-agent-studio.workers.dev");
  expect(html).not.toContain("secret=value");
  expect(redirect.headers.get("content-security-policy")).toContain(
    "frame-ancestors 'none'",
  );
  expect(redirect.headers.get("cookie")).toBeNull();
  expect(studioCutover(request("/"), "broken")?.status).toBe(503);
});
