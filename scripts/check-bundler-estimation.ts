// Read-only provider acceptance using transient state overrides. No send RPC.
import { readFileSync, writeFileSync } from "node:fs";
import ganache from "ganache";
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeFunctionData,
  parseEther,
  toHex,
  keccak256,
  encodeAbiParameters,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { compile } from "./compile-contracts";
import artifact from "../config/self-funded-wallet.json";
import { AGENT_ENTRY_POINT } from "../shared/self-funded";
const endpoint = (process.env.PROBE_BUNDLER_URL || readFileSync("secrets/agent-bundler-url.txt", "utf8"))
  .replace(/^\uFEFF/, "")
  .trim();
const stateEndpoint = process.env.PROBE_RPC_URL || endpoint;
const pimlico = process.env.PROBE_BUNDLER_PROVIDER === "pimlico";
const report: any = {
  observedAt: new Date().toISOString(),
  externalTransactionsSubmitted: false,
  simulatedVenue: true,
  provider: pimlico ? "pimlico" : "rundler",
  checks: [],
};
async function rpc(method: string, params: any[]) {
  if (
    ![
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_chainId",
      "eth_estimateUserOperationGas",
      "pimlico_getUserOperationGasPrice",
      "rundler_getUserOperationGasPrice",
    ].includes(method)
  )
    throw Error("Read-only method required");
  const bundlerMethod = /UserOperation/.test(method);
  if (bundlerMethod) await new Promise(r => setTimeout(r, 3500));
  const target = bundlerMethod ? endpoint : stateEndpoint;
  const r = await fetch(target, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const j: any = await r.json();
  if (j.error)
    throw Error(
      JSON.stringify(j.error)
        .replaceAll(target, "[endpoint]")
        .replace(/https?:\/\/[^\s"\\]+/g, "[endpoint]"),
    );
  if (!r.ok) throw Error("Provider HTTP " + r.status);
  return j.result;
}
let provider: any;
try {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const contracts = await compile();
  provider = ganache.provider({
    logging: { quiet: true },
    chain: {
      chainId: 4663,
      hardfork: "shanghai",
      time: new Date(Number(BigInt(block.timestamp)) * 1000),
    },
    wallet: { totalAccounts: 3 },
  });
  const accounts = Object.values(provider.getInitialAccounts()).map((x: any) =>
    privateKeyToAccount(x.secretKey),
  );
  const chain = defineChain({
    id: 4663,
    name: "Local only",
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["http://local-only"] } },
  });
  const client = createPublicClient({
    transport: custom(provider),
    cacheTime: 0,
  });
  const wallet = createWalletClient({
    chain,
    transport: custom(provider),
    account: accounts[0],
  });
  const addresses: any[] = [];
  const wait = async (hash: any) => {
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw Error("Local deployment failed");
    return r;
  };
  const deploy = async (abi: any, bytecode: any, args: any[] = []) => {
    const r = await wait(await wallet.deployContract({ abi, bytecode, args }));
    addresses.push(r.contractAddress);
    return r.contractAddress!;
  };
  const proto = async (name: string, args: any[] = []) => {
    const c = contracts["TestProtocol.sol"][name];
    return deploy(c.abi, `0x${c.evm.bytecode.object}`, args);
  };
  await provider.request({
    method: "evm_setAccountCode",
    params: [
      AGENT_ENTRY_POINT,
      await rpc("eth_getCode", [AGENT_ENTRY_POINT, "latest"]),
    ],
  });
  const factory = await proto("TestFactory"),
    v4 = await proto("TestV4"),
    token = await proto("TestToken"),
    curve = await proto("TestCurve", [token]);
  await wait(
    await wallet.writeContract({
      address: factory,
      abi: contracts["TestProtocol.sol"].TestFactory.abi,
      functionName: "add",
      args: [token, curve],
    }),
  );
  const config = `0x${"ab".repeat(32)}`;
  const policy = {
    operator: accounts[1].address,
    configHash: config,
    expiry: BigInt(block.timestamp) + 86400n,
    perTrade: parseEther(".01"),
    dailyLimit: parseEther("1"),
    totalLimit: parseEther("2"),
    reserveFloor: parseEther(".02"),
    maxDailyTrades: 10n,
    maxSlippageBps: 100n,
    maxPositions: 2n,
    maxGasWei: parseEther(".1"),
  };
  const agent = await deploy(
    artifact.abi,
    `0x${contracts["SelfFundedAgentWallet.sol"].SelfFundedAgentWallet.evm.bytecode.object}`,
    [
      accounts[0].address,
      factory,
      v4,
      v4,
      4663n,
      config,
      policy,
      AGENT_ENTRY_POINT,
    ],
  );
  const overrides: any = {};
  for (const address of addresses) {
    const state: any = {};
    for (let slot = 0; slot < 40; slot++) {
      const value = await client.getStorageAt({
        address,
        slot: toHex(slot, { size: 32 }),
      });
      state[toHex(slot, { size: 32 })] = toHex(
        value && value !== "0x" ? BigInt(value) : 0n,
        { size: 32 },
      );
    }
    overrides[address] = {
      code: await client.getCode({ address }),
      balance: toHex(parseEther("10")),
      stateDiff: state,
    };
  }
  const base = BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }],
        [token, 0n],
      ),
    ),
  );
  for (let i = 0n; i < 15n; i++) {
    const slot = toHex(base + i, { size: 32 }),
      value = await client.getStorageAt({ address: factory, slot });
    overrides[factory].stateDiff[slot] = toHex(
      value && value !== "0x" ? BigInt(value) : 0n,
      { size: 32 },
    );
  }
  const operation: any = {
    sender: agent,
    nonce: "0x0",
    callData: encodeFunctionData({
      abi: artifact.abi,
      functionName: "trade",
      args: [
        token,
        true,
        parseEther(".01"),
        1n,
        BigInt(block.timestamp) + 240n,
        0n,
        config,
      ],
    }),
    callGasLimit: "0x0",
    verificationGasLimit: "0x0",
    preVerificationGas: "0x0",
    maxFeePerGas: "0x0",
    maxPriorityFeePerGas: "0x0",
    signature: `0x${"11".repeat(32)}${"22".repeat(32)}1b`,
  };
  const estimate = await rpc("eth_estimateUserOperationGas", [
    operation,
    AGENT_ENTRY_POINT,
    overrides,
  ]);
  report.estimate = estimate;
  console.log("Provider preliminary estimate passed", JSON.stringify(estimate));
  for (const key of [
    "callGasLimit",
    "verificationGasLimit",
    "preVerificationGas",
  ])
    operation[key] = toHex(
      (BigInt(estimate[key]) * 120n + 99n) / 100n +
        (key === "verificationGasLimit" ? 100000n : 0n),
    );
  const fees = await rpc(pimlico ? "pimlico_getUserOperationGasPrice" : "rundler_getUserOperationGasPrice", []);
  const suggested = pimlico ? fees.fast : fees.suggested;
  operation.maxFeePerGas = suggested.maxFeePerGas;
  operation.maxPriorityFeePerGas = suggested.maxPriorityFeePerGas;
  // Recompute the final prefund using the provider's actual fee recommendation.
  operation.preVerificationGas = "0x0";
  report.paidEstimate = await rpc("eth_estimateUserOperationGas", [
    operation,
    AGENT_ENTRY_POINT,
    overrides,
  ]);
  report.success = true;
  console.log(
    "Provider paid estimate passed",
    JSON.stringify(report.paidEstimate),
  );
} catch (e: any) {
  report.success = false;
  report.error = String(e.message)
    .replaceAll(endpoint, "[endpoint]")
    .slice(0, 2000);
  console.log("Provider estimate failed:", report.error);
  process.exitCode = 1;
} finally {
  await provider?.disconnect();
  writeFileSync(
    process.env.PROBE_REPORT_PATH || "artifacts/bundler-estimation-check.json",
    JSON.stringify(report, null, 2),
  );
}
