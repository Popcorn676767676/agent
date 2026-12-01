import { readFile, mkdir, writeFile } from "node:fs/promises";
import solc from "solc";
export async function compile() {
  const names = [
    "AgentWallet.sol",
    "AutoAgentWallet.sol",
    "SelfFundedAgentWallet.sol",
    "PonsV4Executor.sol",
    "PonsV4Quoter.sol",
    "MontraExecution.sol",
    "TestProtocol.sol",
  ];
  const sources: Record<string, { content: string }> = {};
  for (const name of names) {
    try {
      sources[name] = { content: await readFile(`contracts/${name}`, "utf8") };
    } catch {
      if (name !== "TestProtocol.sol") throw new Error(`Missing ${name}`);
    }
  }
  const result = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources,
        settings: {
          optimizer: { enabled: true, runs: 200 },
          evmVersion: "shanghai",
          viaIR: true,
          outputSelection: {
            "*": {
              "*": [
                "abi",
                "evm.bytecode.object",
                "evm.deployedBytecode.object",
              ],
            },
          },
        },
      }),
    ),
  );
  const errors = (result.errors ?? []).filter(
    (e: any) => e.severity === "error",
  );
  if (errors.length)
    throw new Error(errors.map((e: any) => e.formattedMessage).join("\n"));
  return result.contracts;
}
if (process.argv[1]?.endsWith("compile-contracts.ts")) {
  const contracts = await compile();
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/contracts.json",
    JSON.stringify(contracts, null, 2),
  );
  console.log("Solidity contracts compiled. This is not a security audit.");
}
