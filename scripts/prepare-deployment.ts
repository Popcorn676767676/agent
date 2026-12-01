import { writeFile, mkdir } from "node:fs/promises";
import { encodeDeployData, isAddress, type Address } from "viem";
import { compile } from "./compile-contracts";
import { FACTORY, HOOK, POOL_MANAGER } from "../server/pons";
// Produces unsigned requests only. This script has no signer or broadcast client.
const contracts = await compile();
const mode = process.argv[2] || "venues";
const requests: any[] = [];
function add(file: string, name: string, args: unknown[]) {
  const c = contracts[file][name];
  requests.push({
    name,
    chainId: 4663,
    value: "0x0",
    data: encodeDeployData({
      abi: c.abi,
      bytecode: `0x${c.evm.bytecode.object}`,
      args,
    }),
  });
}
if (mode === "venues") {
  add("PonsV4Executor.sol", "PonsV4Executor", [FACTORY, POOL_MANAGER, HOOK]);
  add("PonsV4Quoter.sol", "PonsV4Quoter", [POOL_MANAGER, FACTORY, HOOK]);
} else if (mode === "factory" && isAddress(process.argv[3] || "")) {
  add("AgentWallet.sol", "AgentWalletFactory", [
    FACTORY,
    process.argv[3] as Address,
    4663,
  ]);
} else
  throw new Error(
    "Usage: npm run prepare:deployment -- venues | factory <verified-executor-address>",
  );
await mkdir("artifacts", { recursive: true });
await writeFile(
  `artifacts/unsigned-${mode}.json`,
  JSON.stringify(
    {
      notice:
        "UNREVIEWED. No transaction has been signed or submitted. Owner authorization is required after independent review and verification.",
      requests,
    },
    null,
    2,
  ),
);
console.log("Unsigned deployment requests prepared; no deployment occurred.");
