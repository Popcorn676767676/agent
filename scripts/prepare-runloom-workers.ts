import { mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import deployments from "../config/elysium-deployments.json";
import { requireSelfFundedReview } from "../server/auto-wallet";
import { parseManifest } from "../server/pons";
import { liveRelease } from "../shared/live-release";
import { ELYSIUM_CHAIN_ID } from "../shared/network";

const [databaseId, indexProvider, releaseFile] = process.argv.slice(2);
if (!z.uuid().safeParse(databaseId).success)
  throw new Error("Usage: prepare-runloom-workers <execution D1 UUID> [montra] [verified execution manifest]");
if (indexProvider && indexProvider !== "montra")
  throw new Error("Unknown index provider");
const manifest = releaseFile ? parseManifest(JSON.parse(await readFile(releaseFile, "utf8"))) : null;
const release = {
  EXECUTION_MODE: manifest ? "live" : "standby",
  ...(manifest && { VERIFIED_MANIFEST_JSON: JSON.stringify(manifest) }),
};
if (manifest) {
  const [executor, walletFactory] = deployments.contracts;
  if (liveRelease(release)?.chainId !== ELYSIUM_CHAIN_ID ||
      manifest.v4Executor.toLowerCase() !== executor.address.toLowerCase() ||
      manifest.walletFactory.toLowerCase() !== walletFactory.address.toLowerCase())
    throw new Error("Elysium manifest does not match the confirmed deployment");
  requireSelfFundedReview(manifest);
}
const trading = {
  LIVE_TRADING_ENABLED: manifest ? "true" : "false",
  ...(manifest && {
    AGENT_BUNDLER_PROVIDER: "pimlico",
    AGENT_BUNDLER_URL: `https://public.pimlico.io/v2/${ELYSIUM_CHAIN_ID}/rpc`,
    VERIFIED_MANIFEST_JSON: release.VERIFIED_MANIFEST_JSON,
  }),
};
const origin = "https://runloom-elysium.afterfill-elysium.workers.dev";
const accountId = "6d06669b4b4a65c5218a8237e388fc9f";
const studio = {
  database_name: "runloom-elysium",
  database_id: "556431d2-6150-460b-a828-3250bccb5467",
  migrations_dir: "../../cloudflare/d1",
};
if (databaseId === studio.database_id)
  throw new Error("The execution store must be a separate D1 database");
const names = {
  db: "runloom-elysium-db",
  signer: "runloom-elysium-signer",
  engine: "runloom-elysium-engine",
  api: "runloom-elysium-api",
};
const common = {
  account_id: accountId,
  compatibility_date: "2026-10-18",
  workers_dev: false,
  preview_urls: false,
};
const database = { binding: "DATABASE_SERVICE", service: names.db };
const publicSite = {
  ...common,
  name: "runloom-elysium",
  main: "../../cloudflare/free-worker.ts",
  workers_dev: true,
  vars: {
    APP_ORIGIN: origin,
    ELYSIUM_DEPLOYMENT_BUNDLE_ID: deployments.bundleId,
  },
  d1_databases: [{ binding: "DB", ...studio }],
  triggers: { crons: ["0 * * * *"] },
  assets: {
    directory: "../../dist",
    binding: "ASSETS",
    not_found_handling: "single-page-application",
    run_worker_first: true,
  },
};
const prepare = {
  db: {
    ...common,
    name: names.db,
    main: "../../cloudflare/d1-service.ts",
    d1_databases: [
      {
        binding: "DB",
        database_name: "runloom-elysium-execution",
        database_id: databaseId,
        migrations_dir: "../../cloudflare/d1-execution",
      },
    ],
  },
  signer: {
    ...common,
    name: names.signer,
    main: "../../cloudflare/native-signer.ts",
    compatibility_flags: [
      "nodejs_compat",
      "nodejs_compat_do_not_populate_process_env",
    ],
    services: [database],
    vars: release,
  },
  engine: {
    ...common,
    name: names.engine,
    main: "../../cloudflare/native-engine.ts",
    compatibility_flags: ["nodejs_compat"],
    services: [database, { binding: "SIGNER_SERVICE", service: names.signer }],
    durable_objects: {
      bindings: [{ name: "LOOPS", class_name: "ExecutionLoop" }],
    },
    migrations: [{ tag: "v1", new_sqlite_classes: ["ExecutionLoop"] }],
    triggers: { crons: ["* * * * *"] },
    vars: {
      ...release,
      ...trading,
      MARKET_DATA_MODE: "live-window",
      SIGNER_URL: "http://loopi-signer.internal",
      SIGNER_TRANSPORT: "cloudflare-binding",
      PONS_RPC_MIN_SPACING_MS: "200",
      ...(indexProvider === "montra" && {
        PONS_INDEX_RPC_URL: "https://rpc.montramarkets.xyz",
      }),
    },
  },
  api: {
    ...common,
    name: names.api,
    main: "../../cloudflare/native-api.ts",
    compatibility_flags: ["nodejs_compat"],
    services: [database],
    d1_databases: [{ binding: "RATE_DB", ...studio }],
    vars: {
      NODE_ENV: "production",
      APP_ORIGIN: origin,
      MARKET_DATA_MODE: "live-window",
      ...trading,
      ELYSIUM_DEPLOYMENT_BUNDLE_ID: deployments.bundleId,
    },
  },
  ...(manifest && {
    freeze: { ...publicSite, vars: { ...publicSite.vars, STUDIO_CUTOVER: "freeze" } },
    site: { ...publicSite, services: [{ binding: "EXECUTION_API", service: names.api }] },
  }),
};
const directory = ".data/runloom-native-release";
await mkdir(directory, { recursive: true });
for (const [service, config] of Object.entries(prepare))
  await writeFile(
    `${directory}/wrangler.${service}.jsonc`,
    JSON.stringify(config, null, 2) + "\n",
  );
console.log(
  `Prepared ${Object.keys(prepare).length} Worker configs in ${directory} (${release.EXECUTION_MODE}).`,
);
