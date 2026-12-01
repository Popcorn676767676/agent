import { z } from "zod";
import { isAddress, keccak256, toHex } from "viem";
import { agentInput, strategySchema } from "../shared/config";
import { canonical } from "../shared/canonical";
import { json, type DB } from "./db";

const hash = (value: unknown) => keccak256(toHex(canonical(value)));
const fingerprint = z.string().regex(/^0x[0-9a-f]{64}$/);
const time = z.string().datetime({ offset: true });
const agentRow = z
  .object({
    id: z.string().uuid(),
    owner: z
      .string()
      .refine(isAddress)
      .transform((v) => v.toLowerCase()),
    profile: z.string(),
    config: z.string(),
    config_hash: fingerprint,
    request_key: z.string().uuid(),
    request_digest: fingerprint,
    version: z.number().int().positive().max(100000),
    status: z.enum(["draft", "awaiting authorization", "paused", "archived"]),
    wallet: z.null(),
    created_at: time,
    updated_at: time,
    last_data_at: z.null(),
    error: z.string().nullable(),
  })
  .strict();
const historyRow = z
  .object({
    agent_id: z.string().uuid(),
    version: z.number().int().positive(),
    config: z.string(),
    hash: fingerprint,
    approved_at: time,
  })
  .strict();

export function validateStudioExport(input: unknown) {
  const data = z
    .object({
      schema: z.literal("loopi-studio-export-v1"),
      agents: z.array(agentRow).max(100000),
      configurations: z.array(historyRow).max(1000000),
    })
    .strict()
    .parse(input);
  const ids = new Set<string>(),
    requests = new Set<string>();
  const histories = new Map<
    string,
    {
      version: number;
      config: z.infer<typeof strategySchema>;
      hash: string;
      approved_at: string;
    }[]
  >();
  for (const row of data.configurations) {
    const config = strategySchema.parse(JSON.parse(row.config));
    if (hash(config) !== row.hash)
      throw new Error("Configuration history fingerprint mismatch");
    const list = histories.get(row.agent_id) || [];
    list.push({ ...row, config });
    histories.set(row.agent_id, list);
  }
  const agents = data.agents.map((row) => {
    const request = `${row.owner}:${row.request_key}`;
    if (ids.has(row.id) || requests.has(request))
      throw new Error("Duplicate source identity");
    ids.add(row.id);
    requests.add(request);
    const { profile, config } = agentInput.parse({
      profile: JSON.parse(row.profile),
      config: JSON.parse(row.config),
    });
    if (hash(config) !== row.config_hash)
      throw new Error("Current configuration fingerprint mismatch");
    if (Date.parse(row.updated_at) < Date.parse(row.created_at))
      throw new Error("Invalid source timestamps");
    const history = (histories.get(row.id) || []).sort(
      (a, b) => a.version - b.version,
    );
    if (
      history.length !== row.version ||
      history.some((entry, i) => entry.version !== i + 1)
    )
      throw new Error("Incomplete source version history");
    if (history.at(-1)!.hash !== row.config_hash)
      throw new Error("Latest history differs from agent settings");
    return { ...row, profile, config, history };
  });
  if ([...histories.keys()].some((id) => !ids.has(id)))
    throw new Error("Orphan source configuration");
  return agents;
}

// One atomic transaction. No sessions, on-chain wallets, positions or permissions
// are imported. Existing target records are never overwritten.
export async function importStudio(db: DB, input: unknown, apply = false) {
  const agents = validateStudioExport(input);
  let inserted = 0,
    existing = 0;
  const rollback = new Error("Expected dry-run rollback");
  try {
    await db.transaction(async (tx) => {
      if (db.kind === "postgres")
        await tx.query("SELECT pg_advisory_xact_lock(4663,20261019)");
      const pending: typeof agents = [];
      for (const row of agents) {
        const target = (
          await tx.query("SELECT * FROM agents WHERE id=$1 FOR UPDATE", [
            row.id,
          ])
        ).rows[0];
        if (target) {
          const history = (
            await tx.query(
              "SELECT version,config,hash,approved_at FROM configurations WHERE agent_id=$1 ORDER BY version",
              [row.id],
            )
          ).rows;
          const request = (
            await tx.query(
              "SELECT agent_id,digest FROM create_requests WHERE owner=$1 AND request_key=$2",
              [row.owner, row.request_key],
            )
          ).rows[0];
          const job = (
            await tx.query("SELECT agent_id FROM jobs WHERE agent_id=$1", [
              row.id,
            ])
          ).rows[0];
          const equalHistory =
            history.length === row.history.length &&
            history.every(
              (entry, i) =>
                entry.version === row.history[i].version &&
                entry.hash === row.history[i].hash &&
                canonical(entry.config) === canonical(row.history[i].config) &&
                new Date(entry.approved_at).toISOString() ===
                  new Date(row.history[i].approved_at).toISOString(),
            );
          if (
            target.owner !== row.owner ||
            target.wallet !== null ||
            target.version !== row.version ||
            target.status !== row.status ||
            canonical(target.profile) !== canonical(row.profile) ||
            canonical(target.config) !== canonical(row.config) ||
            !equalHistory ||
            new Date(target.created_at).toISOString() !==
              new Date(row.created_at).toISOString() ||
            new Date(target.updated_at).toISOString() !==
              new Date(row.updated_at).toISOString() ||
            request?.agent_id !== row.id ||
            request?.digest !== row.request_digest ||
            !job
          )
            throw new Error(
              "Target collision or changed target; nothing overwritten",
            );
          existing++;
          continue;
        }
        pending.push(row);
      }
      for (const row of pending) {
        await tx.query(
          "INSERT INTO agents(id,owner,profile,config,version,status,wallet,created_at,updated_at,last_data_at,error) VALUES($1,$2,$3,$4,$5,$6,NULL,$7,$8,NULL,$9)",
          [
            row.id,
            row.owner,
            json(row.profile),
            json(row.config),
            row.version,
            row.status,
            row.created_at,
            row.updated_at,
            row.error,
          ],
        );
        for (const entry of row.history)
          await tx.query(
            "INSERT INTO configurations(agent_id,version,config,hash,approved_at) VALUES($1,$2,$3,$4,$5)",
            [
              row.id,
              entry.version,
              json(entry.config),
              entry.hash,
              entry.approved_at,
            ],
          );
        await tx.query("INSERT INTO jobs(agent_id) VALUES($1)", [row.id]);
        await tx.query(
          "INSERT INTO create_requests(owner,request_key,agent_id,digest) VALUES($1,$2,$3,$4)",
          [row.owner, row.request_key, row.id, row.request_digest],
        );
        inserted++;
      }
      if (!apply) throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  return {
    sourceAgents: agents.length,
    inserted,
    existing,
    applied: apply,
    liveAgentsCreated: 0,
  };
}
