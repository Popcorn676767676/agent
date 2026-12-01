import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createHardhatRuntimeEnvironment } from "hardhat/hre";
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeFunctionData,
  http,
  isAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  entryPoint07Abi,
  entryPoint07Address,
  getUserOperationHash,
  toPackedUserOperation,
} from "viem/account-abstraction";
import {
  ELYSIUM_CHAIN_ID,
  ELYSIUM_CURRENCY,
  ELYSIUM_RPC,
} from "../shared/network";
import {
  montraDeployment,
  montraLaunches,
  quoteMontra,
  readMontraPool,
} from "../server/montra";
import { compile } from "./compile-contracts";

const rpc = process.env.ELYSIUM_FORK_RPC_URL || ELYSIUM_RPC;
const remote = createPublicClient({
  transport: http(rpc, { timeout: 20_000, retryCount: 0 }),
});
const blockNumber = process.env.ELYSIUM_FORK_BLOCK
  ? BigInt(process.env.ELYSIUM_FORK_BLOCK)
  : (await remote.getBlockNumber()) - 12n;
const block = await remote.getBlock({ blockNumber });
const { factory, lens, router } = await montraDeployment(remote, blockNumber);
const pinnedToken = process.env.ELYSIUM_FORK_TOKEN;
if (pinnedToken && !isAddress(pinnedToken))
  throw new Error("Invalid Elysium fork token");
const candidates = pinnedToken
  ? [{ token: pinnedToken as Address, poolId: undefined }]
  : (await montraLaunches(remote, factory, blockNumber - 999n, blockNumber))
      .slice(-8)
      .reverse()
      .map(({ args }) => ({ token: args.token, poolId: args.poolId }));
const amount = parseEther("0.001");
let selected: { token: Address; hook: Address } | undefined;
for (const candidate of candidates) {
  try {
    const pool = await readMontraPool(remote, candidate.token, blockNumber);
    if (candidate.poolId) assert.equal(pool.poolId, candidate.poolId);
    const received = await quoteMontra(remote, pool, true, amount);
    await quoteMontra(remote, pool, false, received);
    selected = { token: candidate.token, hook: pool.key.hooks };
    break;
  } catch (error) {
    if (pinnedToken) throw error;
    // Recently launched pools can temporarily refuse otherwise valid quotes.
  }
}
if (!selected)
  throw new Error(
    "No native HYPE launch with executable buy and sell quotes in the confirmed range",
  );
const { token, hook } = selected;
const compiled = await compile();
const artifact = compiled["MontraExecution.sol"].MontraExecution;
const factoryArtifact = compiled["AgentWallet.sol"].AgentWalletFactory;
const privateKey = generatePrivateKey();
const owner = privateKeyToAccount(privateKey);
const hre = await createHardhatRuntimeEnvironment({
  networks: {
    fork: {
      type: "edr-simulated",
      chainType: "generic",
      chainId: ELYSIUM_CHAIN_ID,
      hardfork: "cancun",
      forking: { url: rpc, blockNumber: Number(blockNumber) },
      accounts: [{ privateKey, balance: parseEther("1").toString() }],
    },
  },
});
const connection = await hre.network.create("fork");
try {
  await connection.provider.request({ method: "evm_mine", params: [] });
  const chain = defineChain({
    id: ELYSIUM_CHAIN_ID,
    name: "Local Elysium fork",
    nativeCurrency: ELYSIUM_CURRENCY,
    rpcUrls: { default: { http: ["http://in-process-only"] } },
  });
  const transport = custom(connection.provider);
  const client = createPublicClient({ transport });
  const wallet = createWalletClient({ account: owner, chain, transport });
  const receipt = async (hash: Hex) => {
    const result = await client.waitForTransactionReceipt({ hash });
    assert.equal(result.status, "success");
    return result;
  };
  const deployed = await receipt(
    await wallet.deployContract({
      abi: artifact.abi,
      bytecode: `0x${artifact.evm.bytecode.object}`,
      args: [lens, router, hook],
    }),
  );
  assert(deployed.contractAddress);
  const address = deployed.contractAddress;
  const deployedFactory = await receipt(
    await wallet.deployContract({
      abi: factoryArtifact.abi,
      bytecode: `0x${factoryArtifact.evm.bytecode.object}`,
      args: [address, address, ELYSIUM_CHAIN_ID],
    }),
  );
  assert(deployedFactory.contractAddress);
  for (const functionName of ["ponsFactory", "v4"] as const) {
    assert(isAddressEqual(
      await client.readContract({
        address: deployedFactory.contractAddress,
        abi: factoryArtifact.abi,
        functionName,
      }) as Address,
      address,
    ));
  }
  const erc20 = parseAbi([
    "function approve(address,uint256) returns (bool)",
    "function balanceOf(address) view returns (uint256)",
    "function allowance(address,address) view returns (uint256)",
  ]);
  const quote = async (buy: boolean, input: bigint) => {
    const result = await client.simulateContract({
      address,
      abi: artifact.abi,
      functionName: "quote",
      args: [token, buy, input],
    });
    const [spent, output] = result.result as [bigint, bigint];
    assert.equal(spent, input);
    assert(output > 0n);
    return output;
  };
  const buy = await quote(true, amount);
  await receipt(
    await wallet.writeContract({
      address,
      abi: artifact.abi,
      functionName: "trade",
      args: [token, true, amount, (buy * 99n) / 100n],
      value: amount,
    }),
  );
  const received = await client.readContract({
    address: token,
    abi: erc20,
    functionName: "balanceOf",
    args: [owner.address],
  });
  assert(received > 0n);
  await receipt(
    await wallet.writeContract({
      address: token,
      abi: erc20,
      functionName: "approve",
      args: [address, received],
    }),
  );
  const sell = await quote(false, received);
  await receipt(
    await wallet.writeContract({
      address,
      abi: artifact.abi,
      functionName: "trade",
      args: [token, false, received, (sell * 99n) / 100n],
    }),
  );
  for (const holder of [owner.address, address]) {
    assert.equal(
      await client.readContract({
        address: token,
        abi: erc20,
        functionName: "balanceOf",
        args: [holder],
      }),
      0n,
    );
  }
  assert.equal(
    await client.readContract({
      address: token,
      abi: erc20,
      functionName: "allowance",
      args: [address, router],
    }),
    0n,
  );
  const operator = privateKeyToAccount(generatePrivateKey());
  assert.equal(await client.getBalance({ address: operator.address }), 0n);
  const agentArtifact =
    compiled["SelfFundedAgentWallet.sol"].SelfFundedAgentWallet;
  const configHash = `0x${"ab".repeat(32)}` as Hex;
  const expiry = (await client.getBlock()).timestamp + 86400n;
  const deployedAgent = await receipt(
    await wallet.deployContract({
      abi: agentArtifact.abi,
      bytecode: `0x${agentArtifact.evm.bytecode.object}`,
      args: [
        owner.address,
        address,
        address,
        address,
        ELYSIUM_CHAIN_ID,
        configHash,
        {
          operator: operator.address,
          configHash,
          expiry,
          perTrade: parseEther("0.01"),
          dailyLimit: parseEther("0.1"),
          totalLimit: parseEther("0.2"),
          reserveFloor: parseEther("0.01"),
          maxDailyTrades: 10n,
          maxSlippageBps: 100n,
          maxPositions: 3n,
          maxGasWei: parseEther("0.03"),
        },
        entryPoint07Address,
      ],
    }),
  );
  assert(deployedAgent.contractAddress);
  const agent = deployedAgent.contractAddress;
  await receipt(
    await wallet.sendTransaction({ to: agent, value: parseEther("0.2") }),
  );
  const held = () =>
    client.readContract({
      address: token,
      abi: erc20,
      functionName: "balanceOf",
      args: [agent],
    });
  const deposit = () =>
    client.readContract({
      address: entryPoint07Address,
      abi: entryPoint07Abi,
      functionName: "balanceOf",
      args: [agent],
    });
  const execute = async (isBuy: boolean, input: bigint, tradeNonce: bigint) => {
    const deadline = (await client.getBlock()).timestamp + 60n;
    const minimum = ((await quote(isBuy, input)) * 99n) / 100n;
    const operation = {
      sender: agent,
      nonce: await client.readContract({
        address: entryPoint07Address,
        abi: entryPoint07Abi,
        functionName: "getNonce",
        args: [agent, 0n],
      }),
      callData: encodeFunctionData({
        abi: agentArtifact.abi,
        functionName: "trade",
        args: [token, isBuy, input, minimum, deadline, tradeNonce, configHash],
      }),
      callGasLimit: 3_000_000n,
      verificationGasLimit: 500_000n,
      preVerificationGas: 100_000n,
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 1_000_000n,
      signature: "0x" as Hex,
    };
    operation.signature = await operator.signMessage({
      message: {
        raw: getUserOperationHash({
          userOperation: operation,
          entryPointAddress: entryPoint07Address,
          entryPointVersion: "0.7",
          chainId: ELYSIUM_CHAIN_ID,
        }),
      },
    });
    const result = await receipt(
      await wallet.writeContract({
        address: entryPoint07Address,
        abi: entryPoint07Abi,
        functionName: "handleOps",
        args: [[toPackedUserOperation(operation)], owner.address],
        gas: 4_500_000n,
      }),
    );
    const events = parseEventLogs({
      abi: entryPoint07Abi,
      eventName: "UserOperationEvent",
      logs: result.logs,
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].args.success, true);
    assert(events[0].args.actualGasCost > 0n);
  };
  await execute(true, amount, 0n);
  const agentTokens = await held();
  assert(agentTokens > 0n);
  await execute(false, agentTokens, 1n);
  assert.equal(await held(), 0n);
  assert((await deposit()) > 0n);
  for (const [functionName, args] of [
    ["setPaused", [true]],
    ["withdrawAllETH", []],
  ] as const)
    await receipt(
      await wallet.writeContract({
        address: agent,
        abi: agentArtifact.abi,
        functionName,
        args,
      }),
    );
  assert.equal(await client.getBalance({ address: agent }), 0n);
  assert.equal(await deposit(), 0n);
  if (process.env.RUNLOOM_PROVE_AGENT_CYCLE === "true") {
    const { proveForkAgentCycle } = await import("./prove-fork-agent-cycle");
    await proveForkAgentCycle({
      provider: connection.provider, client, chain, owner, operator, token,
      executor: address, walletFactory: deployedFactory.contractAddress, factory, lens, router, hook,
    });
  }
  const upstream = Object.fromEntries(
    await Promise.all(
      Object.entries({ lens, router, hook }).map(async ([name, address]) => {
        const code = await client.getCode({ address });
        assert(code && code !== "0x");
        return [name, { address, runtimeCodeHash: keccak256(code) }];
      }),
    ),
  );
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/elysium-fork-evidence.json",
    JSON.stringify(
      {
        chainId: ELYSIUM_CHAIN_ID,
        blockNumber: blockNumber.toString(),
        blockHash: block.hash,
        token,
        creationHashes: {
          MontraExecution: keccak256(`0x${artifact.evm.bytecode.object}`),
          AgentWalletFactory: keccak256(
            `0x${factoryArtifact.evm.bytecode.object}`,
          ),
          SelfFundedAgentWallet: keccak256(
            `0x${agentArtifact.evm.bytecode.object}`,
          ),
        },
        upstream,
        agentCyclePassed: process.env.RUNLOOM_PROVE_AGENT_CYCLE === "true",
        externalTransactionsSubmitted: false,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `Elysium fork ${blockNumber} (${block.hash}): Montra HYPE swaps, ERC-4337 agent buy and sell, and owner withdrawal passed for ${token}.`,
  );
} finally {
  await connection.close();
}
