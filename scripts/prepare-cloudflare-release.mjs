import fs from "node:fs";
import path from "node:path";

// Produces reviewable configs only: no uploads, secrets, billing or activation.
const image = process.argv[2] || "";
const registry =
  "registry.cloudflare.com/6c4e2529b633191e7377f2324122c3ae/loopi-runtime@sha256:";
if (
  !image.startsWith(registry) ||
  !/^[a-f0-9]{64}$/.test(image.slice(registry.length))
)
  throw new Error("Pass the verified immutable LOOPI registry image reference");
const privateSigner = process.argv.includes("--private-signer");
fs.mkdirSync("artifacts", { recursive: true });
for (const [source, target] of [
  ["wrangler.jsonc", "wrangler.execution.json"],
  ["wrangler.signer.jsonc", "wrangler.signer.json"],
]) {
  const config = JSON.parse(
    fs.readFileSync(source, "utf8").replace(/,\s*([}\]])/g, "$1"),
  );
  config.main = path.resolve(config.main);
  config.vars.DEPLOYMENT_REVISION = image.slice(registry.length);
  if (source === "wrangler.jsonc")
    config.vars.ENGINE_DEPLOYMENT_REVISION = image.slice(registry.length);
  for (const container of config.containers) container.image = image;
  if (source === "wrangler.jsonc" && privateSigner)
    config.services = [
      ...(config.services || []),
      { binding: "SIGNER_SERVICE", service: "loopi-signer" },
    ];
  fs.writeFileSync(
    path.join("artifacts", target),
    JSON.stringify(config, null, 2),
  );
}
console.log(
  "Reviewable Cloudflare configs created; nothing deployed. Background loops, preflight and Telegram remain disabled. Deploy the private signer first if its binding was selected.",
);
