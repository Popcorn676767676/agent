import { beforeAll, afterAll, beforeEach, expect, it } from "vitest";
import ganache from "ganache";
import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeFunctionData,
  parseEther,
  zeroAddress,
  decodeEventLog,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  getUserOperationHash,
  toPackedUserOperation,
} from "viem/account-abstraction";
import entryPointArtifact from "@account-abstraction/contracts/artifacts/EntryPoint.json";
import artifact from "../config/self-funded-wallet.json";
import { compile } from "../scripts/compile-contracts";
let provider: any,
  client: any,
  wallet: any,
  accounts: any[],
  contracts: any,
  ep: any,
  agent: any,
  other: any,
  token: any,
  snapshot: any;
const hash = `0x${"ab".repeat(32)}`;
async function receipt(tx: any) {
  const r = await client.waitForTransactionReceipt({ hash: tx });
  if (r.status !== "success") throw new Error("reverted");
  return r;
}
async function deploy(abi: any, bytecode: any, args: any[] = []) {
  return (
    await receipt(
      await wallet.deployContract({
        account: accounts[0],
        abi,
        bytecode,
        args,
      }),
    )
  ).contractAddress;
}
async function write(
  address: any,
  abi: any,
  functionName: string,
  args: any[] = [],
  who = 0,
) {
  return receipt(
    await wallet.writeContract({
      account: accounts[who],
      address,
      abi,
      functionName,
      args,
    }),
  );
}
async function operation(
  target = agent,
  overrides: any = {},
  signer = accounts[3],
) {
  const nonce = await client.readContract({
    address: ep,
    abi: entryPointArtifact.abi,
    functionName: "getNonce",
    args: [target, 0n],
  });
  const tradeNonce = await client.readContract({
    address: target,
    abi: artifact.abi,
    functionName: "nonce",
  });
  const callData = encodeFunctionData({
    abi: artifact.abi,
    functionName: "trade",
    args: [
      token,
      true,
      parseEther("0.01"),
      1n,
      (await client.getBlock()).timestamp + 120n,
      tradeNonce,
      hash,
    ],
  });
  const op = {
    sender: target,
    nonce,
    callData,
    callGasLimit: 650000n,
    verificationGasLimit: 350000n,
    preVerificationGas: 80000n,
    maxFeePerGas: 2000000000n,
    maxPriorityFeePerGas: 100000000n,
    signature: "0x",
    ...overrides,
  };
  op.signature = await signer.signMessage({
    message: {
      raw: getUserOperationHash({
        userOperation: op,
        entryPointAddress: ep,
        entryPointVersion: "0.7",
        chainId: 31337,
      }),
    },
  });
  return op;
}
async function send(op: any) {
  return write(
    ep,
    entryPointArtifact.abi,
    "handleOps",
    [[toPackedUserOperation(op)], accounts[2].address],
    2,
  );
}
beforeAll(async () => {
  contracts = await compile();
  provider = ganache.provider({
    logging: { quiet: true },
    chain: { chainId: 31337, hardfork: "shanghai" },
    wallet: { totalAccounts: 4 },
    miner: { instamine: "eager" },
  });
  accounts = Object.values(provider.getInitialAccounts()).map((a: any) =>
    privateKeyToAccount(a.secretKey),
  );
  client = createPublicClient({ transport: custom(provider), cacheTime: 0 });
  wallet = createWalletClient({ chain: foundry, transport: custom(provider) });
  const protocol = async (name: string, args: any[] = []) =>
    deploy(
      contracts["TestProtocol.sol"][name].abi,
      `0x${contracts["TestProtocol.sol"][name].evm.bytecode.object}`,
      args,
    );
  ep = await deploy(entryPointArtifact.abi, entryPointArtifact.bytecode);
  const factory = await protocol("TestFactory"),
    v4 = await protocol("TestV4");
  token = await protocol("TestToken");
  const curve = await protocol("TestCurve", [token]);
  await write(factory, contracts["TestProtocol.sol"].TestFactory.abi, "add", [
    token,
    curve,
  ]);
  const policy = {
    operator: accounts[3].address,
    configHash: hash,
    expiry: (await client.getBlock()).timestamp + 86400n,
    perTrade: parseEther(".01"),
    dailyLimit: parseEther(".05"),
    totalLimit: parseEther(".1"),
    reserveFloor: parseEther(".02"),
    maxDailyTrades: 10n,
    maxSlippageBps: 100n,
    maxPositions: 2n,
    maxGasWei: parseEther(".003"),
  };
  const args = [accounts[0].address, factory, v4, v4, 31337n, hash, policy, ep];
  agent = await deploy(artifact.abi, artifact.bytecode, args);
  other = await deploy(artifact.abi, artifact.bytecode, args);
  for (const target of [agent, other])
    await receipt(
      await wallet.sendTransaction({
        account: accounts[0],
        to: target,
        value: parseEther(".2"),
      }),
    );
  // The signing account has literally no ETH. It only authorizes operations.
  await provider.request({
    method: "evm_setAccountBalance",
    params: [accounts[3].address, "0x0"],
  });
  snapshot = await provider.request({ method: "evm_snapshot", params: [] });
}, 120000);
beforeEach(async () => {
  await provider.request({ method: "evm_revert", params: [snapshot] });
  snapshot = await provider.request({ method: "evm_snapshot", params: [] });
});
afterAll(async () => {
  await provider?.disconnect();
});
it("ships the exact compiled self-funded contract", () => {
  expect(artifact.bytecode).toBe(
    `0x${contracts["SelfFundedAgentWallet.sol"].SelfFundedAgentWallet.evm.bytecode.object}`,
  );
});
it("pays actual gas from one agent while the signing wallet has zero ETH and the other agent is unchanged", async () => {
  const before = await client.getBalance({ address: agent });
  const untouched = await client.getBalance({ address: other });
  const r = await send(await operation());
  let event: any;
  for (const log of r.logs)
    try {
      const parsed = decodeEventLog({
        abi: entryPointArtifact.abi,
        data: log.data,
        topics: log.topics,
      });
      if (parsed.eventName === "UserOperationEvent") event = parsed.args;
    } catch {}
  expect(event.success).toBe(true);
  expect(event.actualGasCost).toBeGreaterThan(0n);
  const deposit = await client.readContract({
    address: ep,
    abi: entryPointArtifact.abi,
    functionName: "balanceOf",
    args: [agent],
  });
  expect(before - (await client.getBalance({ address: agent })) - deposit).toBe(
    parseEther(".01") + event.actualGasCost,
  );
  expect(await client.getBalance({ address: accounts[3].address })).toBe(0n);
  expect(await client.getBalance({ address: other })).toBe(untouched);
});
it("rejects cross-agent signatures, excess fees and direct operator execution", async () => {
  const signed = await operation();
  await expect(send({ ...signed, sender: other })).rejects.toThrow();
  await expect(
    send(await operation(agent, { maxFeePerGas: 100000000000n })),
  ).rejects.toThrow();
  await expect(send(await operation(agent, {}, accounts[1]))).rejects.toThrow();
  await expect(
    client.call({
      account: accounts[3].address,
      to: agent,
      data: signed.callData,
    }),
  ).rejects.toThrow();
});
it("never authorizes withdrawals or sponsorship through a trading signature", async () => {
  const data = encodeFunctionData({
    abi: artifact.abi,
    functionName: "withdraw",
    args: [zeroAddress, 1n],
  });
  await expect(
    send(await operation(agent, { callData: data })),
  ).rejects.toThrow();
  const signed = await operation();
  await send(signed);
  await expect(send(signed)).rejects.toThrow();
});
it("an expired signed operation cannot execute, consume its nonce or charge the agent; a fresh operation with that nonce can execute once", async () => {
  const signed = await operation(other);
  const before = await client.getBalance({ address: other });
  await provider.request({ method: "evm_increaseTime", params: [180] });
  await provider.request({ method: "evm_mine", params: [] });
  await expect(send(signed)).rejects.toThrow();
  expect(await client.getBalance({ address: other })).toBe(before);
  expect(
    await client.readContract({
      address: ep,
      abi: entryPointArtifact.abi,
      functionName: "getNonce",
      args: [other, 0n],
    }),
  ).toBe(signed.nonce);
  const fresh = await operation(other);
  expect(fresh.nonce).toBe(signed.nonce);
  const receipt = await send(fresh);
  expect(
    receipt.logs.some((log: any) => {
      try {
        const parsed: any = decodeEventLog({
          abi: entryPointArtifact.abi,
          data: log.data,
          topics: log.topics,
        });
        return (
          parsed.eventName === "UserOperationEvent" &&
          parsed.args.success === true
        );
      } catch {
        return false;
      }
    }),
  ).toBe(true);
  await expect(send(fresh)).rejects.toThrow();
});
it("returns both wallet ETH and unused gas deposit only to the owner", async () => {
  await send(await operation());
  await write(agent, artifact.abi, "setPaused", [true]);
  await expect(
    write(agent, artifact.abi, "withdrawAllETH", [], 1),
  ).rejects.toThrow();
  await write(agent, artifact.abi, "withdrawAllETH");
  expect(await client.getBalance({ address: agent })).toBe(0n);
  expect(
    await client.readContract({
      address: ep,
      abi: entryPointArtifact.abi,
      functionName: "balanceOf",
      args: [agent],
    }),
  ).toBe(0n);
  expect(
    await client.readContract({
      address: token,
      abi: contracts["TestProtocol.sol"].TestToken.abi,
      functionName: "balanceOf",
      args: [agent],
    }),
  ).toBeGreaterThan(0n);
});
it("does not spend the trading reserve when balance is insufficient after prefund", async () => {
  const reserve = parseEther(".02");
  await provider.request({
    method: "evm_setAccountBalance",
    params: [agent, `0x${(reserve + parseEther(".01")).toString(16)}`],
  });
  const r = await send(await operation());
  const events = r.logs.flatMap((log: any) => {
    try {
      return [
        decodeEventLog({
          abi: entryPointArtifact.abi,
          data: log.data,
          topics: log.topics,
        }),
      ];
    } catch {
      return [];
    }
  });
  const opEvent: any = events.find(
    (e: any) => e.eventName === "UserOperationEvent",
  );
  expect(opEvent.args.success).toBe(false);
  expect(
    await client.readContract({
      address: agent,
      abi: artifact.abi,
      functionName: "nonce",
    }),
  ).toBe(0n);
  expect(
    await client.readContract({
      address: token,
      abi: contracts["TestProtocol.sol"].TestToken.abi,
      functionName: "balanceOf",
      args: [agent],
    }),
  ).toBe(0n);
  // Even a failed inclusion costs gas; authorization remains recorded.
  expect(
    await client.readContract({
      address: agent,
      abi: artifact.abi,
      functionName: "gasCommitted",
    }),
  ).toBeGreaterThan(0n);
  expect(await client.getBalance({ address: agent })).toBeGreaterThan(reserve);
});
