import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { compile } from "./compile-contracts";
const compiled = (await compile())["AutoAgentWallet.sol"].AutoAgentWallet;
const artifact = {
  abi: compiled.abi,
  bytecode: `0x${compiled.evm.bytecode.object}`,
  sourceSha256: createHash("sha256")
    .update(await readFile("contracts/AutoAgentWallet.sol"))
    .digest("hex"),
};
await writeFile("config/auto-wallet.json", JSON.stringify(artifact, null, 2));
console.log("Automatic wallet artifact built; no chain transaction sent.");
