import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Completely local: isolated Docker network, throwaway Postgres, no real keys,
// RPC access, cloud credentials or Telegram delivery. No production DB access.
const docker =
  process.env.DOCKER_PATH ||
  (process.platform === "win32"
    ? path.join(
        process.env.LOCALAPPDATA,
        "Programs/DockerDesktop/resources/bin/docker.exe",
      )
    : "docker");
const image = process.env.LOOPI_TEST_IMAGE || "loopi-runtime:private-signer";
const suffix = randomBytes(5).toString("hex");
const network = `loopi-test-${suffix}`;
const pg = `${network}-pg`,
  signer = `${network}-signer`,
  engine = `${network}-engine`;
const token = randomBytes(32).toString("hex");
const created = [];
let networkCreated = false,
  stage = "create-isolated-network";
function command(args) {
  const result = spawnSync(docker, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
  });
  if (result.status !== 0) throw new Error("Local Docker operation failed");
  return result.stdout.trim();
}
async function poll(check, attempts = 40) {
  for (let n = 0; n < attempts; n++) {
    try {
      if (await check()) return;
    } catch {
      /* Bounded startup retry. */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Readiness timeout");
}
try {
  command(["network", "create", "--internal", network]);
  networkCreated = true;
  command([
    "run",
    "--rm",
    "-d",
    "--name",
    pg,
    "--network",
    network,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=loopi",
    "postgres:18-bookworm",
  ]);
  created.push(pg);
  stage = "postgres-ready";
  await poll(() =>
    command([
      "exec",
      pg,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
    ]).includes("accepting connections"),
  );
  const common = [
    "--network",
    network,
    "-e",
    "NODE_ENV=test",
    "-e",
    `DATABASE_URL=postgres://postgres@${pg}:5432/loopi`,
    "-e",
    `SIGNER_AUTH_TOKEN=${token}`,
    "-e",
    "LIVE_TRADING_ENABLED=false",
    "-e",
    "PONS_RPC_URL=http://unreachable.invalid",
  ];
  stage = "start-keyless-signer";
  command([
    "run",
    "--rm",
    "-d",
    "--name",
    signer,
    ...common,
    "--network-alias",
    "loopi-signer.internal",
    "-e",
    "SIGNER_HOST=0.0.0.0",
    "-e",
    "SIGNER_PORT=3002",
    image,
    "node",
    "dist-server/signing-service.mjs",
  ]);
  created.push(signer);
  stage = "start-standby-engine";
  command([
    "run",
    "--rm",
    "-d",
    "--name",
    engine,
    ...common,
    "-e",
    "HOST=0.0.0.0",
    "-e",
    "PORT=3001",
    "-e",
    "ENGINE_SERVICES=none",
    "-e",
    "SIGNER_URL=http://loopi-signer.internal:3002",
    image,
    "node",
    "dist-server/engine-main.mjs",
  ]);
  created.push(engine);
  // The probe below uses the isolated Docker network. It does not claim that
  // Cloudflare's reserved-origin outbound binding has been exercised.
  stage = "standby-engine-ready";
  await poll(
    () =>
      command([
        "exec",
        engine,
        "node",
        "--input-type=module",
        "-e",
        "const r=await fetch('http://127.0.0.1:3001/health',{signal:AbortSignal.timeout(2000)}); const h=await r.json(); if(!r.ok||h.status!=='running'||h.services.length)process.exit(1); console.log('verified');",
      ]) === "verified",
  );
  stage = "keyless-signer-transport";
  const probe = `const origin='http://loopi-signer.internal:3002';
    const denied=await fetch(origin+'/v1/health'); if(denied.status!==401)process.exit(1);
    const headers={authorization:'Bearer '+process.env.SIGNER_AUTH_TOKEN};
    const health=await fetch(origin+'/v1/health',{headers}); const value=await health.json();
    if(!health.ok||value.chainId!==4663||value.operator!==null||value.signingEnabled!==false)process.exit(1);
    const refused=await fetch(origin+'/v1/sign',{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'});
    if(refused.status!==400)process.exit(1); console.log('verified');`;
  await poll(
    () =>
      command(["exec", engine, "node", "--input-type=module", "-e", probe]) ===
      "verified",
  );
  stage = "no-financial-state";
  assert.equal(
    command([
      "exec",
      pg,
      "psql",
      "-U",
      "postgres",
      "-d",
      "loopi",
      "-Atc",
      "SELECT count(*) FROM signer_requests",
    ]),
    "0",
  );
  assert.equal(
    command([
      "exec",
      pg,
      "psql",
      "-U",
      "postgres",
      "-d",
      "loopi",
      "-Atc",
      "SELECT count(*) FROM transactions",
    ]),
    "0",
  );
  assert.equal(
    command([
      "exec",
      pg,
      "psql",
      "-U",
      "postgres",
      "-d",
      "loopi",
      "-Atc",
      "SELECT count(*) FROM migrations",
    ]),
    "5",
  );
  const report = {
    observedAt: new Date().toISOString(),
    image,
    localOnly: true,
    standbyEngine: true,
    authenticatedPrivateNetwork: true,
    unauthorizedRejected: true,
    operatorKeyPresent: false,
    signingRejected: true,
    backgroundLoopsStarted: false,
    financialRows: 0,
    migrations: 5,
    cloudflareBindingVerified: false,
  };
  mkdirSync("artifacts", { recursive: true });
  writeFileSync(
    "artifacts/local-services.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error(
    `Local services check failed at ${stage}; no production services or funds were used.`,
  );
  for (const name of created) {
    const result = spawnSync(docker, ["logs", "--tail", "12", name], {
      encoding: "utf8",
      windowsHide: true,
    });
    const safe = ((result.stdout || "") + (result.stderr || ""))
      .split(token)
      .join("[test-token]")
      .replace(/(?:https?|postgres):\/\/[^\s"']+/g, "[endpoint]");
    console.error(`${name}: ${safe.slice(0, 1800)}`);
  }
  process.exitCode = 1;
} finally {
  for (const name of created.reverse()) {
    try {
      command(["rm", "-f", "-v", name]);
    } catch {
      console.error(`Remove local test container ${name} manually`);
      process.exitCode = 1;
    }
  }
  if (networkCreated) {
    try {
      command(["network", "rm", network]);
    } catch {
      process.exitCode = 1;
    }
  }
}
