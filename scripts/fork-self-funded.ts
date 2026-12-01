import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createHardhatRuntimeEnvironment } from "hardhat/hre";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  defineChain,
  http,
  parseAbi,
  parseEther,
  zeroAddress,
  type Address,
} from "viem";
import { compile } from "./compile-contracts";
import { encodeFunctionData } from "viem";
import {
  getUserOperationHash,
  toPackedUserOperation,
  entryPoint07Address,
} from "viem/account-abstraction";
import epArtifact from "@account-abstraction/contracts/artifacts/EntryPoint.json";
import legacyArtifact from "../config/self-funded-wallet-v3.json";
import { checkAccountValidationTrace } from "./check-account-validation-trace";

// Remote RPC is only consumed by read clients and EDR's fork loader.
// Signed transactions are sent exclusively to this in-process EDR provider.
const evidence = JSON.parse(readFileSync("config/pons-evidence.json", "utf8"));
const factoryAbi = JSON.parse(
  readFileSync("config/abi/factory.json", "utf8").replace(/^\uFEFF/, ""),
);
const hookAbi = JSON.parse(
  readFileSync("config/abi/memeHook.json", "utf8").replace(/^\uFEFF/, ""),
);
const rpc = readFileSync("secrets/agent-bundler-url.txt", "utf8").trim();
const remote = createPublicClient({
  transport: http(rpc, { timeout: 20_000, retryCount: 0 }),
});
const artifacts = await compile();
const historical = JSON.parse(
  readFileSync("docs/fork-auto-wallet-result.json", "utf8"),
);
const blockNumber = BigInt(historical.forkBlock);
assert.equal(await remote.getChainId(), 4663);
await remote.getTransactionCount({ address: zeroAddress, blockNumber });
const forkBlock = await remote.getBlock({ blockNumber });
const factory = evidence.contracts.factory.address as Address;
const token = historical.token as Address;
const keys = [generatePrivateKey(), generatePrivateKey()];
const [owner, operator] = keys.map((key) => privateKeyToAccount(key));
const report: any = {
  observedAt: new Date().toISOString(),
  runtime: "Hardhat 3.20.0 EDR Cancun generic EVM",
  chainId: 4663,
  forkBlock: blockNumber.toString(),
  forkBlockHash: forkBlock.hash,
  token,
  externalTransactionsSubmitted: false,
  success: false,
  checks: [],
  sourceSha256: Object.fromEntries(
    [
      "SelfFundedAgentWallet.sol",
      "AgentWallet.sol",
      "PonsV4Executor.sol",
      "PonsV4Quoter.sol",
    ].map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(`contracts/${name}`))
        .digest("hex"),
    ]),
  ),
};
console.log("LOCAL Cancun fork", report.forkBlock, report.forkBlockHash, token);
const hre = await createHardhatRuntimeEnvironment({
  networks: {
    fork: {
      type: "edr-simulated",
      chainType: "generic",
      chainId: 4663,
      hardfork: "cancun",
      forking: { url: rpc, blockNumber: Number(blockNumber) },
      blockGasLimit: 100_000_000,
      accounts: keys.map((privateKey) => ({
        privateKey,
        balance: parseEther("1000").toString(),
      })),
    },
  },
});
const connection = await hre.network.create("fork");
const checked = (name: string, details?: unknown) => {
  report.checks.push({ name, passed: true, details });
  console.log("PASS", name, details ?? "");
};
try {
  // EDR needs a local successor block to apply the explicit configured hardfork
  // instead of asking for historical activation rules on unknown chain 4663.
  await connection.provider.request({ method: "evm_mine", params: [] });
  const chain = defineChain({
    id: 4663,
    name: "LOCAL Robinhood fork",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["http://in-process-only"] } },
  });
  const client = createPublicClient({ transport: custom(connection.provider) });
  const wallet = createWalletClient({
    chain,
    transport: custom(connection.provider),
  });
  const abi = (file: string, name: string) => artifacts[file][name].abi;
  const receipt = async (hash: any) => {
    const r = await client.waitForTransactionReceipt({ hash });
    assert.equal(r.status, "success");
    return r;
  };
  const deploy = async (file: string, name: string, args: any[]) => {
    const a = artifacts[file][name];
    return (
      await receipt(
        await wallet.deployContract({
          account: owner,
          abi: a.abi,
          bytecode: `0x${a.evm.bytecode.object}`,
          args,
        }),
      )
    ).contractAddress as Address;
  };
  const write = async (
    address: Address,
    contractAbi: any,
    functionName: string,
    args: any[] = [],
    signer = owner,
    value = 0n,
  ) =>
    receipt(
      await wallet.writeContract({
        address,
        abi: contractAbi,
        functionName,
        args,
        account: signer,
        value,
        gas: 30_000_000n,
      }),
    );
  const erc20 = parseAbi([
    "function balanceOf(address) view returns(uint256)",
    "function allowance(address,address) view returns(uint256)",
  ]);
  const launch = () =>
    client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "getLaunchedToken",
      args: [token],
    }) as Promise<any>;
  const initial = await launch();
  assert.equal(initial.phase, 0);
  assert.equal(initial.exists, true);
  assert.equal(initial.pairToken, zeroAddress);
  const executor = await deploy("PonsV4Executor.sol", "PonsV4Executor", [
    factory,
    evidence.contracts.poolManager.address,
    evidence.contracts.memeHook.address,
  ]);
  const quoter = await deploy("PonsV4Quoter.sol", "PonsV4Quoter", [
    evidence.contracts.poolManager.address,
    factory,
    evidence.contracts.memeHook.address,
  ]);
  const config = `0x${"ce".repeat(32)}`;
  const policy = {
    operator: operator.address,
    configHash: config,
    expiry: (await client.getBlock()).timestamp + 86400n,
    perTrade: parseEther("10"),
    dailyLimit: parseEther("20"),
    totalLimit: parseEther("20"),
    reserveFloor: parseEther("1"),
    maxDailyTrades: 30n,
    maxSlippageBps: 100n,
    maxPositions: 3n,
    maxGasWei: parseEther("0.01"),
  };
  const agent = await deploy(
    "SelfFundedAgentWallet.sol",
    "SelfFundedAgentWallet",
    [
      owner.address,
      factory,
      executor,
      quoter,
      4663,
      config,
      policy,
      entryPoint07Address,
    ],
  );
  const aa = abi("SelfFundedAgentWallet.sol", "SelfFundedAgentWallet");
  assert.equal(
    await client.readContract({
      address: agent,
      abi: aa,
      functionName: "walletVersion",
    }),
    4n,
  );
  const legacy = (
    await receipt(
      await wallet.deployContract({
        account: owner,
        abi: legacyArtifact.abi,
        bytecode: legacyArtifact.bytecode as `0x${string}`,
        args: [
          owner.address,
          factory,
          executor,
          quoter,
          4663,
          config,
          policy,
          entryPoint07Address,
        ],
      }),
    )
  ).contractAddress!;
  await receipt(
    await wallet.sendTransaction({
      account: owner,
      to: legacy,
      value: parseEther("30"),
    }),
  );
  let legacyRegressionChecked = false;
  await receipt(
    await wallet.sendTransaction({
      account: owner,
      to: agent,
      value: parseEther("30"),
    }),
  );
  assert.equal(
    await client.readContract({
      address: agent,
      abi: aa,
      functionName: "autoDiscoveryEnabled",
    }),
    true,
  );
  await connection.provider.request({
    method: "hardhat_setBalance",
    params: [operator.address, "0x0"],
  });
  checked("operator has zero ETH; per-agent EntryPoint funding");
  const tokenBalance = () =>
    client.readContract({
      address: token,
      abi: erc20,
      functionName: "balanceOf",
      args: [agent],
    });
  let nonce = 0n;
  let lastGas = 0n;
  const totalEth = async () =>
    (await client.getBalance({ address: agent })) +
    ((await client.readContract({
      address: entryPoint07Address,
      abi: epArtifact.abi,
      functionName: "balanceOf",
      args: [agent],
    })) as bigint);
  const trade = async (
    buy: boolean,
    amount: bigint,
    minimum = (amount + 10n ** 18n - 1n) / 10n ** 18n,
  ) => {
    const deadline = (await client.getBlock()).timestamp + 120n;
    const op: any = {
      sender: agent,
      nonce: await client.readContract({
        address: entryPoint07Address,
        abi: epArtifact.abi,
        functionName: "getNonce",
        args: [agent, 0n],
      }),
      callData: encodeFunctionData({
        abi: aa,
        functionName: "trade",
        args: [token, buy, amount, minimum, deadline, nonce, config],
      }),
      callGasLimit: 3000000n,
      verificationGasLimit: 500000n,
      preVerificationGas: 100000n,
      maxFeePerGas: 1000000000n,
      maxPriorityFeePerGas: 1000000n,
      signature: "0x",
    };
    op.signature = await operator.signMessage({
      message: {
        raw: getUserOperationHash({
          userOperation: op,
          entryPointAddress: entryPoint07Address,
          entryPointVersion: "0.7",
          chainId: 4663,
        }),
      },
    });
    const deposit = (await client.readContract({
      address: entryPoint07Address,
      abi: epArtifact.abi,
      functionName: "balanceOf",
      args: [agent],
    })) as bigint;
    const maximumCost =
      (BigInt(op.callGasLimit) +
        BigInt(op.verificationGasLimit) +
        BigInt(op.preVerificationGas)) *
      BigInt(op.maxFeePerGas);
    const traceValidation = async (
      target: Address,
      operation: any,
      missing: bigint,
    ) => {
      const hash = getUserOperationHash({
        userOperation: operation,
        entryPointAddress: entryPoint07Address,
        entryPointVersion: "0.7",
        chainId: 4663,
      });
      const data = encodeFunctionData({
        abi: aa,
        functionName: "validateUserOp",
        args: [toPackedUserOperation(operation), hash, missing],
      });
      return (await connection.provider.request({
        method: "debug_traceCall",
        params: [
          { from: entryPoint07Address, to: target, data, gas: "0x7a120" },
          "latest",
          { disableMemory: true, disableStorage: true },
        ],
      })) as any;
    };
    if (!legacyRegressionChecked) {
      const legacyOp = { ...op, sender: legacy };
      legacyOp.signature = await operator.signMessage({
        message: {
          raw: getUserOperationHash({
            userOperation: legacyOp,
            entryPointAddress: entryPoint07Address,
            entryPointVersion: "0.7",
            chainId: 4663,
          }),
        },
      });
      const oldTrace = await traceValidation(legacy, legacyOp, maximumCost);
      assert.throws(
        () => checkAccountValidationTrace(oldTrace, entryPoint07Address),
        /SELFBALANCE/,
      );
      checked(
        "v3 regression reproduces forbidden SELFBALANCE on the same fork",
      );
      legacyRegressionChecked = true;
    }
    const trace = await traceValidation(
      agent,
      op,
      maximumCost > deposit ? maximumCost - deposit : 0n,
    );
    const counts = checkAccountValidationTrace(trace, entryPoint07Address);
    assert.equal(
      BigInt(`0x${trace.returnValue.replace(/^0x/, "")}`) & ((1n << 160n) - 1n),
      0n,
    );
    checked(
      "unstaked account validation trace satisfies scoped ERC-7562 checks",
      { buy, nonce: nonce.toString(), opcodes: counts },
    );
    const r = await write(entryPoint07Address, epArtifact.abi, "handleOps", [
      [toPackedUserOperation(op)],
      owner.address,
    ]);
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
    lastGas = events[0].actualGasCost;
    assert(lastGas > 0n);
    assert.equal(await client.getBalance({ address: operator.address }), 0n);
    nonce++;
    return r;
  };
  await trade(true, parseEther("0.001"));
  const bought = await tokenBalance();
  assert(bought > 0n);
  checked("real curve buy");
  await trade(false, bought / 2n);
  assert.equal(await tokenBalance(), bought - bought / 2n);
  assert.equal(
    await client.readContract({
      address: token,
      abi: erc20,
      functionName: "allowance",
      args: [agent, initial.curve],
    }),
    0n,
  );
  checked("real curve sell and allowance cleared");
  await write(agent, aa, "setPaused", [true]);
  await assert.rejects(trade(true, parseEther("0.001")));
  const beforeWithdrawal = await client.getBalance({ address: agent });
  await write(agent, aa, "withdraw", [zeroAddress, parseEther("0.1")]);
  assert.equal(
    await client.getBalance({ address: agent }),
    beforeWithdrawal - parseEther("0.1"),
  );
  await write(agent, aa, "setPaused", [false]);
  checked("pause, owner withdrawal, resume");
  const beforeCompletion = await totalEth();
  const completionReceipt = await trade(true, parseEther("10"));
  const actualSpent = beforeCompletion - (await totalEth()) - lastGas;
  assert(actualSpent < parseEther("10"));
  assert(actualSpent > 0n);
  let completed = await launch();
  if (completed.phase === 1) {
    await write(factory, factoryAbi, "createGraduatedPool", [token]);
    completed = await launch();
  }
  assert.equal(completed.phase, 2);
  checked("partial curve fill, refund and real v4 graduation", {
    requested: parseEther("10").toString(),
    actualSpent: actualSpent.toString(),
    localTransactionHash: completionReceipt.transactionHash,
  });
  const feePolicy: any = await client.readContract({
    address: factory,
    abi: factoryAbi,
    functionName: "getLaunchFeePolicy",
    args: [token],
  });
  const verifyV4 = async (buy: boolean, amount: bigint) => {
    const beforeTokens = await tokenBalance();
    const beforeEth = await totalEth();
    const quote = await client.simulateContract({
      address: quoter,
      abi: abi("PonsV4Quoter.sol", "PonsV4Quoter"),
      functionName: "quote",
      args: [token, buy, amount],
      account: owner,
    });
    const [quoteInput, quoteOutput] = quote.result as [bigint, bigint];
    assert(quoteInput > 0n && quoteOutput > 0n);
    assert.equal(await tokenBalance(), beforeTokens);
    assert.equal(await totalEth(), beforeEth);
    const r = await trade(buy, amount, (quoteOutput * 99n) / 100n);
    const actualOutput = buy
      ? (await tokenBalance()) - beforeTokens
      : (await totalEth()) - beforeEth + lastGas;
    assert.equal(actualOutput, quoteOutput);
    const fees: any[] = [];
    for (const log of r.logs)
      if (
        log.address.toLowerCase() ===
        evidence.contracts.memeHook.address.toLowerCase()
      ) {
        try {
          const decoded: any = decodeEventLog({
            abi: hookAbi,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "HookFeeCollected") fees.push(decoded.args);
        } catch {
          /* unrelated hook event */
        }
      }
    assert.equal(fees.length, 1);
    const f = fees[0];
    const fee = BigInt(f.feeAmount);
    const tax = BigInt(f.taxAmount);
    // Exact-input swaps charge on output. Event fields are inspected from the
    // verified ABI; assert no fee is silently omitted from actual settlement.
    const gross = actualOutput + fee + tax;
    assert.equal(fee, (gross * BigInt(feePolicy.hookFeeBps)) / 10000n);
    assert.equal(tax, (gross * BigInt(completed.creatorTaxBps)) / 10000n);
    assert.equal(await client.getBalance({ address: executor }), 0n);
    assert.equal(
      await client.readContract({
        address: token,
        abi: erc20,
        functionName: "balanceOf",
        args: [executor],
      }),
      0n,
    );
    checked(
      `real v4 ${buy ? "buy" : "sell"} + quoter + exact hook fees + no retained funds`,
      {
        input: quoteInput.toString(),
        output: actualOutput.toString(),
        fee: fee.toString(),
        creatorTax: tax.toString(),
        hookEvent: f,
        localTransactionHash: r.transactionHash,
      },
    );
  };
  await verifyV4(false, (await tokenBalance()) / 10n);
  await verifyV4(true, parseEther("0.001"));
  await write(agent, aa, "setPaused", [true]);
  const allTokens = await tokenBalance();
  await write(agent, aa, "withdraw", [token, allTokens]);
  await write(agent, aa, "withdrawAllETH", []);
  assert.equal(await totalEth(), 0n);
  assert.equal(await tokenBalance(), 0n);
  assert.equal(await client.getBalance({ address: agent }), 0n);
  checked("final owner withdrawal of ETH and token");
  report.success = true;
} catch (error: any) {
  report.error = {
    message: String(error.shortMessage || error.message).replaceAll(
      rpc,
      "[redacted RPC]",
    ),
  };
  console.error("LOCAL fork failed", report.error);
  process.exitCode = 1;
} finally {
  await connection.close();
  writeFileSync(
    "docs/fork-self-funded-result.json",
    JSON.stringify(
      report,
      (_key, value) => (typeof value === "bigint" ? value.toString() : value),
      2,
    ),
  );
}
