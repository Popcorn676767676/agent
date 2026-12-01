import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { compile } from "./compile-contracts";
const compiled = (await compile())["SelfFundedAgentWallet.sol"]
  .SelfFundedAgentWallet;
await writeFile(
  "config/self-funded-wallet.json",
  JSON.stringify(
    {
      abi: compiled.abi,
      bytecode: `0x${compiled.evm.bytecode.object}`,
      sourceSha256: createHash("sha256")
        .update(await readFile("contracts/SelfFundedAgentWallet.sol"))
        .digest("hex"),
    },
    null,
    2,
  ),
);
console.log("Self-funded wallet artifact built locally; no transaction sent.");
