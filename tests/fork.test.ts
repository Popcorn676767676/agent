import { afterAll, describe, expect, it } from "vitest";
import ganache from "ganache";
import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  parseAbi,
  parseEther,
  zeroAddress,
  type Address,
} from "viem";
import { compile } from "../scripts/compile-contracts";

// Opt-in only. The remote client is read-only. Every signed transaction is sent
// to the in-process Ganache provider, never to the remote RPC.
const enabled = process.env.PONS_FORK_TEST === "true";
let provider: any;
afterAll(async () => {
  if (provider) await provider.disconnect();
});

describe.skipIf(!enabled)("PONS official deployment on a local fork", () => {
  it("executes curve buy/sell, completion, v4 exit, pause and withdrawal", async () => {
    const evidence = JSON.parse(
      readFileSync("config/pons-evidence.json", "utf8"),
    );
    const factoryAbi = JSON.parse(
      readFileSync("config/abi/factory.json", "utf8").replace(/^\uFEFF/, ""),
    );
    const rpc = process.env.PONS_FORK_RPC_URL || evidence.network.rpc;
    const remote = createPublicClient({
      transport: http(rpc, { timeout: 20_000, retryCount: 0 }),
    });
    const artifacts = await compile();
    const blockNumber =
      process.env.PONS_FORK_BLOCK === "latest"
        ? await remote.getBlockNumber()
        : BigInt(process.env.PONS_FORK_BLOCK || evidence.network.blockNumber);
    expect(await remote.getChainId()).toBe(4663);
    // Fail directly on a pruned endpoint before Ganache's asynchronous startup.
    await remote.getTransactionCount({ address: zeroAddress, blockNumber });
    const forkBlock = await remote.getBlock({ blockNumber });
    const factory = evidence.contracts.factory.address as Address;
    let token = evidence.exampleLaunch.token as Address;
    if (process.env.PONS_FORK_BLOCK === "latest") {
      const launches = await remote.getLogs({
        address: factory,
        event: factoryAbi.find(
          (x: any) => x.type === "event" && x.name === "TokenLaunched",
        ),
        fromBlock: blockNumber - 3000n,
        toBlock: blockNumber,
      });
      const latest = launches.at(-1) as any;
      if (!latest?.args?.token)
        throw new Error(
          "No recent real factory launch to exercise on fresh fork",
        );
      token = latest.args.token;
    }
    console.log(
      `Fork source chain=4663 block=${blockNumber} hash=${forkBlock.hash} token=${token}`,
    );
    provider = ganache.provider({
      fork: { url: rpc, blockNumber: Number(blockNumber) },
      logging: { quiet: true },
      chain: { chainId: 4663, hardfork: "shanghai" },
      wallet: { totalAccounts: 3, defaultBalance: 1000 },
      miner: { instamine: "eager", blockGasLimit: 100_000_000 },
    });
    const chain = defineChain({
      id: 4663,
      name: "LOCAL fork of Robinhood Chain",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: ["http://local-in-process-only"] } },
    });
    const client = createPublicClient({ transport: custom(provider) });
    const wallet = createWalletClient({ chain, transport: custom(provider) });
    const signers = Object.values(provider.getInitialAccounts()).map((a: any) =>
      privateKeyToAccount(a.secretKey),
    );
    const owner = signers[0],
      operator = signers[1];
    const localAbi = (file: string, name: string) => artifacts[file][name].abi;
    const receipt = async (hash: any) => {
      const r = await client.waitForTransactionReceipt({ hash });
      if (r.status !== "success")
        throw new Error(`LOCAL transaction reverted: ${hash}`);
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
      abi: any,
      functionName: string,
      args: any[] = [],
      signer = owner,
      value = 0n,
    ) =>
      receipt(
        await wallet.writeContract({
          address,
          abi,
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
    const original = await launch();
    expect(original.exists).toBe(true);
    expect(original.phase).toBe(0);
    expect(original.pairToken).toBe(zeroAddress);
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
    const agent = await deploy("AgentWallet.sol", "AgentWallet", [
      owner.address,
      factory,
      executor,
      4663,
    ]);
    const aa = localAbi("AgentWallet.sol", "AgentWallet");
    await receipt(
      await wallet.sendTransaction({
        account: owner,
        to: agent,
        value: parseEther("30"),
      }),
    );
    const cfg = `0x${"cd".repeat(32)}`;
    await write(agent, aa, "setPolicy", [
      operator.address,
      cfg,
      (await client.getBlock()).timestamp + 86400n,
      parseEther("10"),
      parseEther("20"),
      parseEther("20"),
      parseEther("1"),
      20n,
    ]);
    await write(agent, aa, "allowMarket", [token, [true, 1n, 1n, 10n ** 36n]]);
    await write(agent, aa, "setPaused", [false]);
    const tokenBalance = () =>
      client.readContract({
        address: token,
        abi: erc20,
        functionName: "balanceOf",
        args: [agent],
      });
    let nonce = 0n;
    const trade = async (
      buy: boolean,
      amount: bigint,
      minimum = (amount + 10n ** 18n - 1n) / 10n ** 18n,
    ) => {
      const deadline = (await client.getBlock()).timestamp + 120n;
      const r = await write(
        agent,
        aa,
        "trade",
        [token, buy, amount, minimum, deadline, nonce, cfg],
        operator,
      );
      nonce++;
      return r;
    };
    await trade(true, parseEther("0.001"));
    const bought = await tokenBalance();
    expect(bought).toBeGreaterThan(0n);
    console.log("LOCAL real curve buy passed");
    await trade(false, bought / 2n);
    expect(await tokenBalance()).toBe(bought - bought / 2n);
    expect(
      await client.readContract({
        address: token,
        abi: erc20,
        functionName: "allowance",
        args: [agent, original.curve],
      }),
    ).toBe(0n);
    console.log("LOCAL real curve sell and allowance cleanup passed");
    await write(agent, aa, "setPaused", [true]);
    await expect(trade(true, parseEther("0.001"))).rejects.toThrow();
    const beforeWithdrawal = await client.getBalance({ address: agent });
    await write(agent, aa, "withdraw", [zeroAddress, parseEther("0.1")]);
    expect(await client.getBalance({ address: agent })).toBe(
      beforeWithdrawal - parseEther("0.1"),
    );
    await write(agent, aa, "setPaused", [false]);
    console.log("LOCAL pause, owner withdrawal and resume passed");
    // Ten ETH exceeds this sample's 4.2 ETH threshold. Actual input is refunded
    // by the deployed curve; no launch or quote reserve is fabricated.
    const beforeCompletion = await client.getBalance({ address: agent });
    await trade(true, parseEther("10"));
    expect(
      beforeCompletion - (await client.getBalance({ address: agent })),
    ).toBeLessThan(parseEther("10"));
    let completed = await launch();
    console.log(`LOCAL completion buy phase=${completed.phase}`);
    if (completed.phase === 1) {
      await write(factory, factoryAbi, "createGraduatedPool", [token]);
      completed = await launch();
    }
    expect(completed.phase).toBe(2);
    const sellAmount = (await tokenBalance()) / 10n;
    const quote = await client.simulateContract({
      address: quoter,
      abi: localAbi("PonsV4Quoter.sol", "PonsV4Quoter"),
      functionName: "quote",
      args: [token, false, sellAmount],
      account: owner,
    });
    const [quoteInput, quoteOutput] = quote.result as [bigint, bigint];
    expect(quoteInput).toBeGreaterThan(0n);
    expect(quoteOutput).toBeGreaterThan(0n);
    const beforeExit = await client.getBalance({ address: agent });
    await trade(false, sellAmount, (quoteOutput * 99n) / 100n);
    expect(await client.getBalance({ address: agent })).toBeGreaterThan(
      beforeExit,
    );
    expect(await client.getBalance({ address: executor })).toBe(0n);
    console.log("LOCAL real PoolManager + hook exit passed");
    await write(agent, aa, "setPaused", [true]);
    await expect(trade(true, parseEther("0.001"))).rejects.toThrow();
    const withdrawable = await client.getBalance({ address: agent });
    await write(agent, aa, "withdraw", [zeroAddress, withdrawable]);
    expect(await client.getBalance({ address: agent })).toBe(0n);
    console.log("LOCAL pause and owner withdrawal passed");
  }, 240_000);
});
