import fs from "node:fs";
import path from "node:path";
const mode = process.argv[2];
if (!["off", "freeze", "redirect"].includes(mode))
  throw new Error("Use off, freeze or redirect");
const config = JSON.parse(
  fs.readFileSync("wrangler.free.jsonc", "utf8").replace(/,\s*([}\]])/g, "$1"),
);
config.main = path.resolve(config.main);
config.assets.directory = path.resolve(config.assets.directory);
config.assets.run_worker_first = true;
config.vars.STUDIO_CUTOVER = mode;
fs.mkdirSync("artifacts", { recursive: true });
fs.writeFileSync(
  "artifacts/wrangler.studio-cutover.json",
  JSON.stringify(config, null, 2),
);
console.log(`Prepared studio mode ${mode}; no deployment performed.`);
