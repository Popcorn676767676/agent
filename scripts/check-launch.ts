import "../server/environment";
import { mkdir, writeFile } from "node:fs/promises";
import { createPublicClient, http } from "viem";
import {
  launchChecks,
  safeSignerUrl,
  type LaunchCheck,
} from "../server/launch-checks";
import { loadManifest, PonsAdapter, FACTORY } from "../server/pons";
import { openDb } from "../server/db";

const manifest = await loadManifest();
const checks = launchChecks(process.env, manifest);
// Telegram was postponed. Operational monitoring remains a separate acceptance
// item; this optional delivery integration must not block the core inventory.
const optional = checks.splice(
  checks.findIndex((c) => c.check === "External alert destination"),
  1,
);
for (const check of optional) {
  check.check = "Optional Telegram delivery";
  if (!check.ok)
    check.next =
      "Postponed by the owner; do not request bot setup or enable delivery";
}
const online = process.argv.includes("--online");
async function probe(check: string, run: () => Promise<boolean>, next: string) {
  let ok = false;
  try {
    ok = await run();
  } catch {
    /* Never print raw provider errors or secret URLs. */
  }
  checks.push({ check, ok, next: ok ? "Read-only probe passed" : next });
}
if (online) {
  await probe(
    "Single public studio write endpoint",
    async () => {
      const old = await fetch(
        "https://loopi-studio.loopi-agent-studio.workers.dev/api/session",
        {
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        },
      );
      const moved = (await old.json()) as any;
      const current = await fetch(
        "https://loopi.loopi-agent-studio.workers.dev/api/livez",
        {
          redirect: "error",
          signal: AbortSignal.timeout(45000),
        },
      );
      return (
        old.status === 409 &&
        moved.code === "STUDIO_MOVED" &&
        moved.destination === "https://loopi.loopi-agent-studio.workers.dev" &&
        current.ok &&
        ((await current.json()) as any).status === "ok"
      );
    },
    "Keep the legacy D1 API closed and verify the canonical studio is available; see the completed migration evidence in docs/launch-handoff.md",
  );
  if (process.env.DB_BACKEND === "d1")
    await probe(
      "Deployed Cloudflare D1 storage",
      async () => {
        const response = await fetch(
          "https://loopi.loopi-agent-studio.workers.dev/api/health",
          { redirect: "error", signal: AbortSignal.timeout(45000) },
        );
        return (
          response.ok &&
          ((await response.json()) as any).storage === "cloudflare-d1"
        );
      },
      "Verify the deployed private D1 binding and runtime database selection",
    );
  if (
    checks.find((c) => c.check === "Production PostgreSQL with verified TLS")
      ?.ok
  ) {
    await probe(
      "Database migrations and service heartbeats",
      async () => {
        const db = await openDb();
        try {
          await db.query("SELECT 1 FROM agents LIMIT 0");
          await db.query("SELECT 1 FROM signer_requests LIMIT 0");
          const result = await db.query(
            "SELECT service,ok,updated_at FROM heartbeats WHERE service IN ('indexer','worker')",
          );
          return ["indexer", "worker"].every((s) =>
            result.rows.some(
              (r) =>
                r.service === s &&
                r.ok &&
                Date.now() - new Date(r.updated_at).getTime() < 60000,
            ),
          );
        } finally {
          await db.close();
        }
      },
      "Apply migrations and validate fresh indexer/worker heartbeats on staging",
    );
  }
  if (checks.find((c) => c.check === "Production RPC")?.ok) {
    const rpc = createPublicClient({
      transport: http(process.env.PONS_RPC_URL!, {
        timeout: 10000,
        retryCount: 0,
      }),
    });
    await probe(
      "RPC chain identity",
      async () => (await rpc.getChainId()) === 4663,
      "RPC must serve Robinhood mainnet, chain 4663",
    );
    if (manifest)
      await probe(
        "Deployed runtime identities",
        async () => {
          await new PonsAdapter(rpc).verify(manifest);
          return true;
        },
        "Verify all deployed runtime hashes against the reviewed manifest",
      );
    if (/^[1-9][0-9]*$/.test(process.env.PONS_START_BLOCK || "")) {
      await probe(
        "Historical state and single-block log access",
        async () => {
          const blockNumber = BigInt(process.env.PONS_START_BLOCK!);
          const code = await rpc.getCode({ address: FACTORY, blockNumber });
          await rpc.getLogs({
            address: FACTORY,
            fromBlock: blockNumber,
            toBlock: blockNumber,
          });
          return Boolean(code && code !== "0x");
        },
        "Provider must retain state and logs at the verified start block; also test full backfill separately",
      );
    }
  }
  if (
    safeSignerUrl(process.env.SIGNER_URL, process.env.SIGNER_TRANSPORT) &&
    (process.env.SIGNER_AUTH_TOKEN?.length || 0) >= 32
  ) {
    await probe(
      "Authenticated signer identity",
      async () => {
        const response = await fetch(
          `${process.env.SIGNER_URL!.replace(/\/$/, "")}/v1/health`,
          {
            headers: {
              Authorization: `Bearer ${process.env.SIGNER_AUTH_TOKEN}`,
            },
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!response.ok) return false;
        const value = (await response.json()) as any;
        return (
          value.chainId === 4663 &&
          value.operator?.toLowerCase() === manifest?.operator.toLowerCase()
        );
      },
      "Connect the private signer and verify its public operator identity; this probe never requests a signature",
    );
  }
}
const manual: LaunchCheck[] = [
  {
    check: "Recovery and operational acceptance",
    ok: false,
    next: "Verify backups/restore, nonce recovery, deployment overlap, monitoring and upstream audit findings on deployed services",
  },
  {
    check: "Owner financial authorization",
    ok: false,
    next: "Review exact deployment, funding, markets, limits and policy expiry in the owner wallet after the prerequisites",
  },
];
const report = {
  observedAt: new Date().toISOString(),
  online,
  checks,
  optional,
  manual,
  inventoryComplete: checks.every((c) => c.ok),
  liveTradingAuthorized: false,
  transactionsSent: 0,
};
await mkdir("artifacts", { recursive: true });
await writeFile(
  "artifacts/launch-readiness.json",
  JSON.stringify(report, null, 2),
);
console.table(
  [...checks, ...manual, ...optional].map((c) => ({
    check: c.check,
    status: c.ok ? "CONFIGURED / CHECKED" : "NEEDS ACTION",
    next: c.next,
  })),
);
console.log(
  "Read-only inventory saved to artifacts/launch-readiness.json. No secrets printed, migrations run, flags changed, signatures requested or transactions submitted. Manual acceptance is deliberately separate from automated configuration checks.",
);
if (!report.inventoryComplete || manual.some((c) => !c.ok))
  process.exitCode = 1;
