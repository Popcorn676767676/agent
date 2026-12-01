import fs from "node:fs";
import assert from "node:assert/strict";
import { createHardhatRuntimeEnvironment } from "hardhat/hre";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeFunctionData,
  parseEther,
  parseAbi,
  http,
} from "viem";
import {
  getUserOperationHash,
  toPackedUserOperation,
} from "viem/account-abstraction";
import epArtifact from "@account-abstraction/contracts/artifacts/EntryPoint.json";
import artifact from "../config/self-funded-wallet.json";
import { AGENT_ENTRY_POINT } from "../shared/self-funded";
import { checkAccountValidationTrace } from "./check-account-validation-trace";
import { decodeEventLog } from "viem";

// Reproduce Milo's funded Early Bird buy on a pinned LOCAL fork. Fresh ephemeral
// keys never leave EDR. Remote node is used only by EDR's historical state reader.
const rpc = (process.env.PONS_FORK_RPC_URL || fs.readFileSync("secrets/agent-bundler-url.txt", "utf8")).trim();
const manifest = JSON.parse(
  fs.readFileSync("artifacts/verified-self-funded-manifest.json", "utf8"),
);
const keys = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
const [owner, operator, bundler] = keys.map((key) => privateKeyToAccount(key));
const block = process.env.PONS_FORK_BLOCK === "latest"
  ? Number(await createPublicClient({transport:http(rpc,{retryCount:0})}).getBlockNumber()) - 12
  : Number(process.env.PONS_FORK_BLOCK || 92854557);
const hre = await createHardhatRuntimeEnvironment({
  networks: {
    fork: {
      type: "edr-simulated",
      chainType: "generic",
      chainId: 4663,
      hardfork: "cancun",
      forking: { url: rpc, blockNumber: block },
      accounts: keys.map((privateKey) => ({
        privateKey,
        balance: parseEther("100").toString(),
      })),
    },
  },
});
const connection = await hre.network.create("fork");
const report: any = {
  at: new Date().toISOString(),
  forkBlock: block,
  externalTransactionsSubmitted: false,
  sourceSha256: artifact.sourceSha256,
  success: false,
};
try {
  await connection.provider.request({ method: "evm_mine", params: [] });
  const chain = defineChain({
    id: 4663,
    name: "Local fork",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["http://in-process-only"] } },
  });
  const client = createPublicClient({
    transport: custom(connection.provider),
    cacheTime: 0,
  });
  const wallet = createWalletClient({
    chain,
    transport: custom(connection.provider),
  });
  const receipt = async (hash: any) => {
    const r = await client.waitForTransactionReceipt({ hash });
    assert.equal(r.status, "success");
    return r;
  };
  const configHash = `0x${"aa".repeat(32)}` as const;
  const policy = {
    operator: operator.address,
    configHash,
    expiry: (await client.getBlock()).timestamp + 86400n,
    perTrade: parseEther("0.0001"),
    dailyLimit: parseEther("0.0002"),
    totalLimit: parseEther("0.0002"),
    reserveFloor: parseEther("0.00002"),
    maxDailyTrades: 10n,
    maxSlippageBps: 100n,
    maxPositions: 2n,
    maxGasWei: parseEther("0.0001"),
  };
  const address = (
    await receipt(
      await wallet.deployContract({
        account: owner,
        abi: artifact.abi,
        bytecode: artifact.bytecode as `0x${string}`,
        args: [
          owner.address,
          manifest.contracts.factory.address,
          manifest.v4Executor,
          manifest.contracts.quoter.address,
          4663n,
          configHash,
          policy,
          AGENT_ENTRY_POINT,
        ],
      }),
    )
  ).contractAddress!;
  await receipt(
    await wallet.sendTransaction({
      account: owner,
      to: address,
      value: parseEther("0.00022"),
    }),
  );
  await connection.provider.request({
    method: "hardhat_setBalance",
    params: [operator.address, "0x0"],
  });
  const token = (process.env.PONS_FORK_TOKEN || "0x805aebd3c20c4cdbf18e2d98ded767ec31964271") as `0x${string}`;
  assert(/^0x[0-9a-f]{40}$/i.test(token));
  report.token = token;
  const op: any = {
    sender: address,
    nonce: 0n,
    callData: encodeFunctionData({
      abi: artifact.abi,
      functionName: "trade",
      args: [
        token,
        true,
        policy.perTrade,
        1n,
        (await client.getBlock()).timestamp + 120n,
        0n,
        configHash,
      ],
    }),
    callGasLimit: 650000n,
    verificationGasLimit: 350000n,
    preVerificationGas: 80000n,
    maxFeePerGas: 0x2697856n,
    maxPriorityFeePerGas: 0x19a54en,
    signature: "0x",
  };
  assert(
    op.maxFeePerGas >=
      (await client.getBlock()).baseFeePerGas! + op.maxPriorityFeePerGas,
  );
  const hash = getUserOperationHash({
    userOperation: op,
    entryPointAddress: AGENT_ENTRY_POINT,
    entryPointVersion: "0.7",
    chainId: 4663,
  });
  op.signature = await operator.signMessage({ message: { raw: hash } });
  const maximumCost =
    (BigInt(op.callGasLimit) +
      BigInt(op.verificationGasLimit) +
      BigInt(op.preVerificationGas)) *
    BigInt(op.maxFeePerGas);
  assert(maximumCost <= policy.maxGasWei);
  const trace: any = await connection.provider.request({
    method: "debug_traceCall",
    params: [
      {
        from: AGENT_ENTRY_POINT,
        to: address,
        data: encodeFunctionData({
          abi: artifact.abi,
          functionName: "validateUserOp",
          args: [toPackedUserOperation(op), hash, maximumCost],
        }),
        gas: "0x55730",
      },
      "latest",
      { disableStorage: true, disableMemory: true },
    ],
  });
  checkAccountValidationTrace(trace, AGENT_ENTRY_POINT);
  const r = await receipt(
    await wallet.writeContract({
      account: bundler,
      address: AGENT_ENTRY_POINT,
      abi: epArtifact.abi,
      functionName: "handleOps",
      args: [[toPackedUserOperation(op)], bundler.address],
      gas: 2000000n,
    }),
  );
  const events = r.logs.flatMap((log) => {
    try {
      const e: any = decodeEventLog({
        abi: epArtifact.abi,
        data: log.data,
        topics: log.topics,
      });
      return e.eventName === "UserOperationEvent" ? [e.args] : [];
    } catch {
      return [];
    }
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].success, true);
  const remaining = await client.getBalance({ address });
  const deposit = (await client.readContract({
    address: AGENT_ENTRY_POINT,
    abi: epArtifact.abi,
    functionName: "balanceOf",
    args: [address],
  })) as bigint;
  const tokens = await client.readContract({
    address: token,
    abi: parseAbi(["function balanceOf(address) view returns(uint256)"]),
    functionName: "balanceOf",
    args: [address],
  });
  assert(tokens > 0n);
  assert(remaining >= policy.reserveFloor);
  assert.equal(
    parseEther("0.00022") - remaining - deposit,
    policy.perTrade + events[0].actualGasCost,
  );
  assert.equal(await client.getBalance({ address: operator.address }), 0n);
  Object.assign(report, {
    success: true,
    initialBalance: parseEther("0.00022"),
    order: policy.perTrade,
    remainingBalance: remaining,
    gasDeposit: deposit,
    actualGas: events[0].actualGasCost,
    maximumGas: maximumCost,
    tokens,
    operatorBalance: 0,
    validationRuleRegressionPassed: true,
  });
  if (process.env.PONS_FORK_CHECK_SELL === "true") {
    // A second operation on the same local account closes the acquired position.
    const sale = {
      ...op,
      nonce: 1n,
      callData: encodeFunctionData({
        abi: artifact.abi, functionName: "trade",
        args: [token, false, tokens, 1n, (await client.getBlock()).timestamp + 240n, 1n, configHash],
      }),
      signature: "0x" as `0x${string}`,
    };
    sale.signature = await operator.signMessage({message:{raw:getUserOperationHash({userOperation:sale,entryPointAddress:AGENT_ENTRY_POINT,entryPointVersion:"0.7",chainId:4663})}});
    const sold = await receipt(await wallet.writeContract({account:bundler,address:AGENT_ENTRY_POINT,abi:epArtifact.abi,functionName:"handleOps",args:[[toPackedUserOperation(sale)],bundler.address],gas:2000000n}));
    const saleEvents = sold.logs.flatMap(log => {
      try { const event:any=decodeEventLog({abi:epArtifact.abi,data:log.data,topics:log.topics}); return event.eventName==="UserOperationEvent"?[event.args]:[]; } catch { return []; }
    });
    assert.equal(saleEvents.length,1); assert.equal(saleEvents[0].success,true);
    assert.equal(await client.readContract({address:token,abi:parseAbi(["function balanceOf(address) view returns(uint256)"]),functionName:"balanceOf",args:[address]}),0n);
    assert.equal(await client.getBalance({address:operator.address}),0n);
    report.buyAndSellPassed=true;
    report.localBuyHash=r.transactionHash;
    report.localSellHash=sold.transactionHash;
  }
} catch (error: any) {
  report.success = false;
  report.error = String(error.shortMessage || error.message)
    .replaceAll(rpc, "[RPC]")
    .replace(/https?:\/\/\S+/g, "[endpoint]");
  process.exitCode = 1;
} finally {
  await connection.close();
  const output = JSON.stringify(
    report,
    (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    2,
  );
  fs.writeFileSync(process.env.PONS_FORK_REPORT_PATH || "docs/fork-milo-v4-result.json", output);
  console.log(output);
}
