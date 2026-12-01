import { beforeAll, beforeEach, afterAll, expect, it } from "vitest";
import ganache from "ganache";
import {
  createPublicClient,
  createWalletClient,
  custom,
  parseEther,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { compile } from "../scripts/compile-contracts";
import artifact from "../config/auto-wallet.json";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
let p: any,
  c: any,
  w: any,
  accounts: any[],
  contracts: any,
  agent: any,
  factory: any,
  v4: any,
  snapshot: any;
const tokens: any[] = [],
  curves: any[] = [];
const fingerprint = `0x${"ab".repeat(32)}`;
let policy: any;
const abi = (file: string, name: string) => contracts[file][name].abi;
async function receipt(hash: any) {
  const r = await c.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("reverted");
  return r;
}
async function deploy(file: string, name: string, args: any[] = []) {
  return (
    await receipt(
      await w.deployContract({
        account: accounts[0],
        abi: abi(file, name),
        bytecode: `0x${contracts[file][name].evm.bytecode.object}`,
        args,
      }),
    )
  ).contractAddress;
}
async function write(
  address: any,
  file: string,
  name: string,
  functionName: string,
  args: any[] = [],
  who = 0,
) {
  return receipt(
    await w.writeContract({
      address,
      abi: abi(file, name),
      functionName,
      args,
      account: accounts[who],
    }),
  );
}
const read = (functionName: string) =>
  c.readContract({
    address: agent,
    abi: abi("AutoAgentWallet.sol", "AutoAgentWallet"),
    functionName,
  });
async function trade(
  token: any = tokens[0],
  buy = true,
  amount = parseEther("0.01"),
  who = 1,
  nonce?: bigint,
) {
  return write(
    agent,
    "AutoAgentWallet.sol",
    "AutoAgentWallet",
    "trade",
    [
      token,
      buy,
      amount,
      1n,
      (await c.getBlock()).timestamp + 120n,
      nonce ?? (await read("nonce")),
      fingerprint,
    ],
    who,
  );
}
beforeAll(async () => {
  contracts = await compile();
  p = ganache.provider({
    logging: { quiet: true },
    chain: { chainId: 31337, hardfork: "shanghai" },
    wallet: { totalAccounts: 4 },
    miner: { instamine: "eager" },
  });
  c = createPublicClient({ transport: custom(p) });
  w = createWalletClient({ chain: foundry, transport: custom(p) });
  accounts = Object.values(p.getInitialAccounts()).map((a: any) =>
    privateKeyToAccount(a.secretKey),
  );
  factory = await deploy("TestProtocol.sol", "TestFactory");
  v4 = await deploy("TestProtocol.sol", "TestV4");
  for (let i = 0; i < 2; i++) {
    const token = await deploy("TestProtocol.sol", "TestToken");
    const curve = await deploy("TestProtocol.sol", "TestCurve", [token]);
    tokens.push(token);
    curves.push(curve);
    await write(factory, "TestProtocol.sol", "TestFactory", "add", [
      token,
      curve,
    ]);
  }
  policy = {
    operator: accounts[1].address,
    configHash: fingerprint,
    expiry: (await c.getBlock()).timestamp + 86400n,
    perTrade: parseEther(".01"),
    dailyLimit: parseEther(".03"),
    totalLimit: parseEther(".05"),
    reserveFloor: parseEther(".5"),
    maxDailyTrades: 10n,
    maxSlippageBps: 100n,
    maxPositions: 1n,
  };
  agent = await deploy("AutoAgentWallet.sol", "AutoAgentWallet", [
    accounts[0].address,
    factory,
    v4,
    v4,
    31337n,
    fingerprint,
    policy,
  ]);
  await receipt(
    await w.sendTransaction({
      account: accounts[0],
      to: agent,
      value: parseEther("1"),
    }),
  );
  snapshot = await p.request({ method: "evm_snapshot", params: [] });
}, 90000);
beforeEach(async () => {
  await p.request({ method: "evm_revert", params: [snapshot] });
  snapshot = await p.request({ method: "evm_snapshot", params: [] });
});
afterAll(async () => {
  await p?.disconnect();
});
it("ships exact compiled source and bytecode", () => {
  expect(artifact.sourceSha256).toBe(
    createHash("sha256")
      .update(readFileSync("contracts/AutoAgentWallet.sol"))
      .digest("hex"),
  );
  expect(artifact.bytecode).toBe(
    `0x${contracts["AutoAgentWallet.sol"].AutoAgentWallet.evm.bytecode.object}`,
  );
});
it("buys a discovered token without allowMarket and raises weak minima to the quote-based floor", async () => {
  expect(await read("autoDiscoveryEnabled")).toBe(true);
  await trade();
  expect(
    await c.readContract({
      address: curves[0],
      abi: abi("TestProtocol.sol", "TestCurve"),
      functionName: "lastMinimum",
    }),
  ).toBeGreaterThan(parseEther("9"));
  expect(await read("openPositions")).toBe(1n);
});
it("enforces maximum positions and releases a slot after selling", async () => {
  await trade();
  await expect(trade(tokens[1])).rejects.toThrow();
  const quantity = await c.readContract({
    address: tokens[0],
    abi: abi("TestProtocol.sol", "TestToken"),
    functionName: "balanceOf",
    args: [agent],
  });
  await trade(tokens[0], false, quantity);
  expect(await read("openPositions")).toBe(0n);
  await trade(tokens[1]);
  expect(await read("openPositions")).toBe(1n);
});
it("refuses unregistered venues, unauthorized senders and nonce reuse", async () => {
  await expect(trade(accounts[3].address)).rejects.toThrow();
  await expect(trade(tokens[0], true, parseEther(".01"), 2)).rejects.toThrow();
  await trade();
  await expect(
    trade(tokens[0], true, parseEther(".01"), 1, 0n),
  ).rejects.toThrow();
});
it("retains spending, reserve, pause and owner-only withdrawal controls", async () => {
  await expect(trade(tokens[0], true, parseEther(".02"))).rejects.toThrow();
  await write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "setPaused", [
    true,
  ]);
  await expect(trade()).rejects.toThrow();
  await expect(
    write(
      agent,
      "AutoAgentWallet.sol",
      "AutoAgentWallet",
      "withdraw",
      [zeroAddress, 1n],
      1,
    ),
  ).rejects.toThrow();
  await write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "withdraw", [
    zeroAddress,
    parseEther(".5"),
  ]);
  await write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "setPaused", [
    false,
  ]);
  await expect(trade()).rejects.toThrow();
});
it("only the owner can change discovery limits, and only while paused", async () => {
  await expect(
    write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "setAutoPolicy", [
      policy,
    ]),
  ).rejects.toThrow();
  await write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "setPaused", [
    true,
  ]);
  await expect(
    write(
      agent,
      "AutoAgentWallet.sol",
      "AutoAgentWallet",
      "setAutoPolicy",
      [policy],
      1,
    ),
  ).rejects.toThrow();
  await expect(
    write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "setAutoPolicy", [
      { ...policy, maxSlippageBps: 1001n },
    ]),
  ).rejects.toThrow();
  await write(agent, "AutoAgentWallet.sol", "AutoAgentWallet", "revoke");
  expect(await read("autoDiscoveryEnabled")).toBe(false);
  await expect(trade()).rejects.toThrow();
});
