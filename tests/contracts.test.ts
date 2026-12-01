import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
// Local test-chain accounts exercise the unrestricted lifecycle, not owner access.
vi.mock("../shared/early-access", async (original) => ({
  ...await original<typeof import("../shared/early-access")>(), EARLY_ACCESS_ENABLED: false,
}));
import ganache from "ganache";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  createPublicClient,
  createWalletClient,
  custom,
  parseEther,
  zeroAddress,
  type Address,
} from "viem";
import { compile } from "../scripts/compile-contracts";
import { openDb, migrate, json } from "../server/db";
import { createApp, configHash } from "../server/api";
import { settleFill } from "../server/worker";
import { PonsAdapter } from "../server/pons";
import { DEFAULT_CONFIG } from "../shared/config";
import { decodeEventLog } from "viem";
let provider: any,
  client: any,
  wallet: any,
  signers: any[],
  accounts: Address[],
  contracts: any,
  token: Address,
  factory: Address,
  curve: Address,
  v4: Address,
  agent: Address;
const cfg = "0x" + "ab".repeat(32);
let expiry: bigint;
const abi = (file: string, name: string) => contracts[file][name].abi;
async function deploy(file: string, name: string, args: any[] = []) {
  const c = contracts[file][name];
  const hash = await wallet.deployContract({
    account: signers[0],
    abi: c.abi,
    bytecode: "0x" + c.evm.bytecode.object,
    args,
  });
  return (await client.waitForTransactionReceipt({ hash }))
    .contractAddress as Address;
}
async function write(
  address: Address,
  file: string,
  name: string,
  functionName: string,
  args: any[] = [],
  who = 0,
  value = 0n,
) {
  const hash = await wallet.writeContract({
    address,
    abi: abi(file, name),
    functionName,
    args,
    account: signers[who],
    value,
  });
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("reverted");
  return r;
}
const trade = (
  buy: boolean,
  amount: bigint,
  minimum: bigint,
  nonce: bigint,
  who = 1,
) =>
  write(
    agent,
    "AgentWallet.sol",
    "AgentWallet",
    "trade",
    [token, buy, amount, minimum, expiry - 3300n, nonce, cfg],
    who,
  );
beforeAll(async () => {
  contracts = await compile();
  provider = ganache.provider({
    logging: { quiet: true },
    chain: { chainId: 31337, hardfork: "shanghai" },
    wallet: { totalAccounts: 4 },
    miner: { instamine: "eager" },
  });
  client = createPublicClient({ transport: custom(provider) });
  wallet = createWalletClient({ chain: foundry, transport: custom(provider) });
  accounts = await wallet.getAddresses();
  signers = Object.values(provider.getInitialAccounts()).map((a: any) =>
    privateKeyToAccount(a.secretKey),
  );
  token = await deploy("TestProtocol.sol", "TestToken");
  factory = await deploy("TestProtocol.sol", "TestFactory");
  curve = await deploy("TestProtocol.sol", "TestCurve", [token]);
  v4 = await deploy("TestProtocol.sol", "TestV4");
  await write(factory, "TestProtocol.sol", "TestFactory", "add", [
    token,
    curve,
  ]);
  agent = await deploy("AgentWallet.sol", "AgentWallet", [
    accounts[0],
    factory,
    v4,
    31337,
  ]);
  await wallet.sendTransaction({
    account: signers[0],
    to: agent,
    value: parseEther("1"),
  });
  expiry = (await client.getBlock()).timestamp + 3600n;
  await write(agent, "AgentWallet.sol", "AgentWallet", "setPolicy", [
    accounts[1],
    cfg,
    expiry,
    parseEther(".01"),
    parseEther(".03"),
    parseEther(".1"),
    parseEther(".5"),
    10,
  ]);
  await write(agent, "AgentWallet.sol", "AgentWallet", "allowMarket", [
    token,
    [true, 1n, 1n, parseEther("100")],
  ]);
  await write(agent, "AgentWallet.sol", "AgentWallet", "setPaused", [false]);
});
afterAll(async () => {
  await provider?.disconnect();
});
describe("restricted smart-wallet on local EVM", () => {
  it("rejects unauthorized operator and owner-only withdrawals", async () => {
    await expect(trade(true, parseEther(".01"), 1n, 0n, 2)).rejects.toThrow();
    await expect(
      write(
        agent,
        "AgentWallet.sol",
        "AgentWallet",
        "withdraw",
        [zeroAddress, 1n],
        1,
      ),
    ).rejects.toThrow();
  });
  it("cannot substitute recipient or invoke arbitrary calldata", () => {
    const funcs = abi("AgentWallet.sol", "AgentWallet").filter(
      (x: any) => x.type === "function",
    );
    expect(funcs.some((x: any) => x.name === "execute")).toBe(false);
    expect(
      funcs
        .find((x: any) => x.name === "trade")
        .inputs.some((x: any) => x.name === "recipient"),
    ).toBe(false);
  });
  it("rejects spending bypass and zero minimum", async () => {
    await expect(trade(true, parseEther(".02"), 1n, 0n)).rejects.toThrow();
    await expect(trade(true, parseEther(".01"), 0n, 0n)).rejects.toThrow();
  });
  it("buys into the wallet, rejects replay, supports taxed/refunded-style actual fills", async () => {
    await write(curve, "TestProtocol.sol", "TestCurve", "setCap", [
      parseEther(".005"),
    ]);
    await trade(true, parseEther(".01"), 1n, 0n);
    expect(
      await client.readContract({
        address: token,
        abi: abi("TestProtocol.sol", "TestToken"),
        functionName: "balanceOf",
        args: [agent],
      }),
    ).toBe(parseEther("5"));
    expect(await client.getBalance({ address: agent })).toBe(
      parseEther(".995"),
    );
    await expect(trade(true, parseEther(".01"), 1n, 0n)).rejects.toThrow();
  });
  it("sells only to itself and clears allowance", async () => {
    await trade(false, parseEther("1"), 1n, 1n);
    expect(
      await client.readContract({
        address: token,
        abi: abi("TestProtocol.sol", "TestToken"),
        functionName: "allowance",
        args: [agent, curve],
      }),
    ).toBe(0n);
    expect(await client.getBalance({ address: agent })).toBe(
      parseEther(".996"),
    );
  });
  it("rejects callback withdrawal and unavailable transition", async () => {
    await write(curve, "TestProtocol.sol", "TestCurve", "setAttack", [true]);
    await trade(true, parseEther(".001"), 1n, 2n);
    await write(factory, "TestProtocol.sol", "TestFactory", "phase", [
      token,
      1,
    ]);
    await expect(trade(false, parseEther("1"), 1n, 3n)).rejects.toThrow();
    await write(factory, "TestProtocol.sol", "TestFactory", "phase", [
      token,
      0,
    ]);
  });
  it("separates pause, owner withdrawal and revocation", async () => {
    await write(agent, "AgentWallet.sol", "AgentWallet", "setPaused", [true]);
    await expect(trade(true, parseEther(".001"), 1n, 3n)).rejects.toThrow();
    const balance = await client.getBalance({ address: agent });
    await write(agent, "AgentWallet.sol", "AgentWallet", "withdraw", [
      zeroAddress,
      parseEther(".1"),
    ]);
    expect(await client.getBalance({ address: agent })).toBe(
      balance - parseEther(".1"),
    );
    await write(agent, "AgentWallet.sol", "AgentWallet", "revoke");
    await expect(
      write(agent, "AgentWallet.sol", "AgentWallet", "setPaused", [false]),
    ).rejects.toThrow();
  });
  it("v4 executor uses actual delta and returns all proceeds to caller", async () => {
    const manager = await deploy("TestProtocol.sol", "TestPoolManager");
    const hook = await deploy("TestProtocol.sol", "TestHook");
    const executor = await deploy("PonsV4Executor.sol", "PonsV4Executor", [
      factory,
      manager,
      hook,
    ]);
    await write(factory, "TestProtocol.sol", "TestFactory", "phase", [
      token,
      2,
    ]);
    await write(
      executor,
      "PonsV4Executor.sol",
      "PonsV4Executor",
      "trade",
      [token, true, parseEther(".01"), parseEther("9")],
      0,
      parseEther(".01"),
    );
    expect(
      await client.readContract({
        address: token,
        abi: abi("TestProtocol.sol", "TestToken"),
        functionName: "balanceOf",
        args: [accounts[0]],
      }),
    ).toBe(parseEther("10"));
    await write(token, "TestProtocol.sol", "TestToken", "approve", [
      executor,
      parseEther("2"),
    ]);
    await write(executor, "PonsV4Executor.sol", "PonsV4Executor", "trade", [
      token,
      false,
      parseEther("2"),
      parseEther(".001"),
    ]);
    expect(await client.getBalance({ address: executor })).toBe(0n);
    await expect(
      write(
        executor,
        "PonsV4Executor.sol",
        "PonsV4Executor",
        "unlockCallback",
        ["0x"],
      ),
    ).rejects.toThrow();
  });
  it("v4 quoter returns reverted swap deltas without changing balances", async () => {
    const manager = await deploy("TestProtocol.sol", "TestPoolManager"),
      hook = await deploy("TestProtocol.sol", "TestHook");
    const q = await deploy("PonsV4Quoter.sol", "PonsV4Quoter", [
      manager,
      factory,
      hook,
    ]);
    const result = await client.simulateContract({
      address: q,
      abi: abi("PonsV4Quoter.sol", "PonsV4Quoter"),
      functionName: "quote",
      args: [token, true, parseEther(".01")],
      account: signers[0],
    });
    expect(result.result).toEqual([parseEther(".01"), parseEther("10")]);
    expect(await client.getBalance({ address: q })).toBe(0n);
  });
  it("integrates authenticated create/configure/fund/trade/reconcile/pause/withdraw using only local test assets", async () => {
    const db = await openDb();
    await migrate(db);
    const app = await createApp(db);
    const origin = "http://127.0.0.1:5173";
    const c = (
      await app.inject({
        method: "POST",
        url: "/api/auth/challenge",
        headers: { origin },
        payload: { address: accounts[0], chainId: 99901 },
      })
    ).json();
    const auth = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      headers: { origin },
      payload: {
        nonce: c.nonce,
        signature: await signers[0].signMessage({ message: c.message }),
      },
    });
    const headers = {
      origin,
      cookie: `runloom_session=${auth.cookies[0].value}`,
      "x-csrf-token": auth.json().csrf,
    };
    const created = (
      await app.inject({
        method: "POST",
        url: "/api/agents",
        headers,
        payload: {
          profile: {
            name: "Local integration fixture",
            avatar: "lime",
            description: "TEST ASSETS ONLY",
          },
          config: DEFAULT_CONFIG,
        },
      })
    ).json();
    expect(created.status).toBe("draft");
    const f = await deploy("AgentWallet.sol", "AgentWalletFactory", [
      factory,
      v4,
      31337,
    ]);
    const receipt = await write(
      f,
      "AgentWallet.sol",
      "AgentWalletFactory",
      "create",
      ["0x" + "cd".repeat(32)],
    );
    const event: any = decodeEventLog({
      abi: abi("AgentWallet.sol", "AgentWalletFactory"),
      data: receipt.logs[0].data,
      topics: receipt.logs[0].topics,
    });
    const w = event.args.wallet as Address;
    // Local-only fixture registration: production attach requires the verified chain-4663 factory.
    await db.query(
      "UPDATE agents SET wallet=$1,status='unfunded' WHERE id=$2",
      [w, created.id],
    );
    await wallet.sendTransaction({
      account: signers[0],
      to: w,
      value: parseEther(".02"),
    });
    const cfg2 = configHash(created.config),
      timestamp = (await client.getBlock()).timestamp;
    await write(w, "AgentWallet.sol", "AgentWallet", "setPolicy", [
      accounts[1],
      cfg2,
      timestamp + 3600n,
      parseEther(".001"),
      parseEther(".005"),
      parseEther(".02"),
      parseEther(".01"),
      10,
    ]);
    await write(w, "AgentWallet.sol", "AgentWallet", "allowMarket", [
      token,
      [true, 1n, 1n, parseEther("100")],
    ]);
    await write(w, "AgentWallet.sol", "AgentWallet", "setPaused", [false]);
    await write(factory, "TestProtocol.sol", "TestFactory", "phase", [
      token,
      0,
    ]);
    const tradeReceipt = await write(
      w,
      "AgentWallet.sol",
      "AgentWallet",
      "trade",
      [token, true, parseEther(".001"), 1n, timestamp + 300n, 0n, cfg2],
      1,
    );
    const fill = new PonsAdapter(client).reconcileCurve(
      tradeReceipt.logs,
      curve,
      w,
    );
    await db.query(
      "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('integration',$1,1,'integration',$2,'buy','submitted',$3)",
      [created.id, token, json({ phase: "curve" })],
    );
    await settleFill(
      db,
      { id: "integration", agent_id: created.id, token, side: "buy" },
      {
        tokens: fill.tokensOut,
        quote: fill.quoteIn,
        fees: fill.fee + fill.tax,
        gas: BigInt(tradeReceipt.gasUsed) * BigInt(tradeReceipt.effectiveGasPrice),
      },
      tradeReceipt,
    );
    expect(
      (
        await db.query("SELECT quantity FROM positions WHERE agent_id=$1", [
          created.id,
        ])
      ).rows[0].quantity,
    ).toBe(parseEther("1").toString());
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/agents/${created.id}/action`,
          headers,
          payload: { action: "pause" },
        })
      ).json().status,
    ).toBe("paused");
    await write(w, "AgentWallet.sol", "AgentWallet", "setPaused", [true]);
    await write(w, "AgentWallet.sol", "AgentWallet", "withdraw", [
      zeroAddress,
      parseEther(".019"),
    ]);
    expect(await client.getBalance({ address: w })).toBe(0n);
    await app.close();
    await db.close();
  });
});
