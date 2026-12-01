import fs from "node:fs";
import { spawnSync } from "node:child_process";

// Uses ignored files and stdin only; never argv, logs or a checked-in config.
const mode = process.argv[2];
const read = (name) => fs.readFileSync(`secrets/${name}`, "utf8").trim();
if (!["signer", "engine", "signer-live", "engine-live"].includes(mode))
  throw new Error("Choose signer, engine, signer-live or engine-live");
const signer = mode.startsWith("signer");
const values = { SIGNER_AUTH_TOKEN: read("signer-auth-token.txt") };
if (signer) {
  values.D1_AUTH_TOKEN = read("d1-auth-token.txt");
  values.PONS_RPC_URL = read("pons-rpc-url.txt");
}
if (mode.endsWith("-live")) {
  const manifest = JSON.parse(
    fs.readFileSync("artifacts/verified-mainnet-manifest.json", "utf8"),
  );
  const evidence = JSON.parse(
    fs.readFileSync("artifacts/verified-owner-deployments.json", "utf8"),
  );
  if (manifest.chainId !== 4663 || evidence.receipts?.length !== 3)
    throw new Error("Verified owner deployments required before provisioning");
  values.VERIFIED_MANIFEST_JSON = JSON.stringify(manifest);
  if (signer) {
    const { privateKeyToAccount } = await import("viem/accounts");
    const key = read("operator-private-key.txt");
    if (
      privateKeyToAccount(key).address.toLowerCase() !==
      manifest.operator.toLowerCase()
    )
      throw new Error("Dedicated operator does not match verified manifest");
    values.OPERATOR_PRIVATE_KEY = key;
  }
}
const config = `artifacts/wrangler.${signer ? "signer" : "execution"}.json`;
const result = spawnSync(
  process.execPath,
  [
    "node_modules/wrangler/bin/wrangler.js",
    "secret",
    "bulk",
    "--config",
    config,
  ],
  {
    input: JSON.stringify(values),
    encoding: "utf8",
    windowsHide: true,
  },
);
for (let output of [result.stdout || "", result.stderr || ""]) {
  for (const secret of Object.values(values))
    output = output.split(secret).join("[REDACTED]");
  process.stdout.write(output);
}
process.exitCode = result.status ?? 1;
