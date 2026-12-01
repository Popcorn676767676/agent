import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import deployments from "../config/elysium-deployments.json";

const databaseId = process.argv[2];
if (!z.uuid().safeParse(databaseId).success)
  throw new Error("Usage: prepare-runloom-workers <execution D1 UUID>");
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
    vars: { EXECUTION_MODE: "standby" },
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
      EXECUTION_MODE: "standby",
      LIVE_TRADING_ENABLED: "false",
      MARKET_DATA_MODE: "live-window",
      SIGNER_URL: "http://loopi-signer.internal",
      SIGNER_TRANSPORT: "cloudflare-binding",
      PONS_RPC_URL: "https://rpc.montramarkets.xyz",
      PONS_RPC_MIN_SPACING_MS: "200",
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
      LIVE_TRADING_ENABLED: "false",
      ELYSIUM_DEPLOYMENT_BUNDLE_ID: deployments.bundleId,
    },
  },
};
const directory = ".data/runloom-native-release";
await mkdir(directory, { recursive: true });
for (const [service, config] of Object.entries(prepare))
  await writeFile(
    `${directory}/wrangler.${service}.jsonc`,
    JSON.stringify(config, null, 2) + "\n",
  );
console.log(
  `Prepared four private Workers in ${directory}; production trading is disabled.`,
);
