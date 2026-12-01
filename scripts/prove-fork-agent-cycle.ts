import assert from "node:assert/strict";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import {
  createWalletClient,
  custom,
  keccak256,
  parseEther,
  toHex,
  zeroAddress,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import {
  entryPoint07Abi,
  entryPoint07Address,
  toPackedUserOperation,
} from "viem/account-abstraction";
import { createApp } from "../server/api";
import { SELF_FUNDED_REVIEW_ID } from "../server/auto-wallet";
import { heartbeat } from "../server/db";
import { liveMarketStore } from "../server/live-markets";
import { readMontraPool } from "../server/montra";
import { signerApp } from "../server/signing-service";
import { workerOnce } from "../server/worker";
import { DEFAULT_CONFIG } from "../shared/config";
import {
  ELYSIUM_CHAIN_ID,
  MONTRA_POOL_MANAGER,
  MONTRA_REGISTRY,
} from "../shared/network";
import {
  decodedOperation,
  operationHash,
  operationSchema,
} from "../shared/self-funded";
import { d1Fixture } from "../tests/d1-fixture";

type ForkProvider = {
  request(args: { method: string; params?: any[] }): Promise<unknown>;
};

export async function proveForkAgentCycle({
  provider,
  client,
  chain,
  owner,
  operator,
  token,
  executor,
  walletFactory,
  factory,
  lens,
  router,
  hook,
}: {
  provider: ForkProvider;
  client: PublicClient;
  chain: Chain;
  owner: PrivateKeyAccount;
  operator: PrivateKeyAccount;
  token: Address;
  executor: Address;
  walletFactory: Address;
  factory: Address;
  lens: Address;
  router: Address;
  hook: Address;
}) {
  assert.equal(chain.rpcUrls.default.http[0], "http://in-process-only");
  const forkWallet = createWalletClient({
    account: owner,
    chain,
    transport: custom(provider),
  });
  const readMethods = new Set([
    "eth_chainId",
    "eth_blockNumber",
    "eth_getBlockByNumber",
    "eth_getBlockByHash",
    "eth_getCode",
    "eth_call",
    "eth_estimateGas",
    "eth_feeHistory",
    "eth_gasPrice",
    "eth_maxPriorityFeePerGas",
    "eth_getBalance",
    "eth_getTransactionCount",
    "eth_getTransactionByHash",
    "eth_getTransactionReceipt",
    "eth_getLogs",
  ]);
  const rpc = createServer(async (request, response) => {
    let body = "";
    try {
      for await (const chunk of request) body += chunk;
      const { id, method, params } = JSON.parse(body);
      assert(readMethods.has(method), "Fork RPC bridge is read-only");
      const result = await provider.request({ method, params });
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (error) {
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: String(error) },
        }),
      );
    }
  });
  await new Promise<void>((resolve) => rpc.listen(0, "127.0.0.1", resolve));
  const restore = new Map<string, string | undefined>();
  const originalFetch = globalThis.fetch;
  const { db } = await d1Fixture();
  let api: Awaited<ReturnType<typeof createApp>> | undefined;
  let signer: Awaited<ReturnType<typeof signerApp>> | undefined;
  try {
    const origin = "https://runloom-cycle.test";
    const bundler = "https://runloom-fork-bundler.invalid";
    const signerOrigin = "https://runloom-fork-signer.invalid";
    const authToken = "local-fork-test-token-not-production";
    const contracts = Object.fromEntries(
      await Promise.all(
        Object.entries({
          factory: executor,
          v4Executor: executor,
          quoter: executor,
          walletFactory,
          hook,
          poolManager: MONTRA_POOL_MANAGER,
          montraRegistry: MONTRA_REGISTRY,
          montraFactory: factory,
          montraLens: lens,
          montraRouter: router,
          entryPoint: entryPoint07Address,
        }).map(async ([name, address]) => {
          const code = await client.getCode({ address: address as Address });
          assert(code, `Fork code missing for ${name}`);
          return [name, { address, codeHash: keccak256(code) }];
        }),
      ),
    );
    // This manifest exists only in the in-process fork test. It cannot represent
    // an independent review or a public testnet pass and is never exported.
    for (const [name, value] of Object.entries({
      PONS_RPC_URL: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`,
      PONS_START_BLOCK: "1",
      PONS_RPC_MIN_SPACING_MS: "50",
      MARKET_DATA_MODE: "live-window",
      SIGNER_URL: signerOrigin,
      SIGNER_AUTH_TOKEN: authToken,
      SIGNER_TRANSPORT: "",
      AGENT_BUNDLER_URL: bundler,
      AGENT_BUNDLER_PROVIDER: "pimlico",
      LIVE_TRADING_ENABLED: "true",
      VERIFIED_MANIFEST_PATH: "",
      VERIFIED_MANIFEST_JSON: JSON.stringify({
        chainId: ELYSIUM_CHAIN_ID,
        operator: operator.address,
        walletFactory,
        v4Executor: executor,
        reviewed: true,
        forkTestsPassed: true,
        testnetTestsPassed: true,
        sourceReviewId: "in-process-fork-fixture-only",
        selfFundedWalletReviewId: SELF_FUNDED_REVIEW_ID,
        contracts,
      }),
    })) {
      restore.set(name, process.env[name]);
      process.env[name] = value;
    }
    const inclusions = new Map<string, Hex>();
    globalThis.fetch = async (input, init) => {
      if (String(input) !== bundler) return originalFetch(input, init);
      const { method, params } = JSON.parse(String(init!.body));
      let result: unknown;
      if (method === "pimlico_getUserOperationGasPrice") {
        result = {
          fast: {
            maxFeePerGas: toHex(1_000_000_000n),
            maxPriorityFeePerGas: toHex(1_000_000n),
          },
        };
      } else if (method === "eth_estimateUserOperationGas") {
        result = {
          callGasLimit: toHex(3_000_000n),
          verificationGasLimit: toHex(300_000n),
          preVerificationGas: toHex(100_000n),
        };
      } else if (method === "eth_getUserOperationReceipt") {
        const transactionHash = inclusions.get(params[0]);
        result = transactionHash ? { receipt: { transactionHash } } : null;
      } else if (method === "eth_sendUserOperation") {
        assert.equal(params[1], entryPoint07Address);
        const op = operationSchema.parse(params[0]);
        const hash = operationHash(op, ELYSIUM_CHAIN_ID);
        assert(
          !inclusions.has(hash),
          "Duplicate simulated UserOperation submission",
        );
        const transactionHash = await forkWallet.writeContract({
          address: entryPoint07Address,
          abi: entryPoint07Abi,
          functionName: "handleOps",
          args: [[toPackedUserOperation(decodedOperation(op))], owner.address],
          gas: 5_000_000n,
        });
        assert.equal(
          (await client.waitForTransactionReceipt({ hash: transactionHash }))
            .status,
          "success",
        );
        inclusions.set(hash, transactionHash);
        result = hash;
      } else {
        throw new Error(`Unexpected local bundler request ${method}`);
      }
      return Response.json({ jsonrpc: "2.0", id: 1, result });
    };
    api = await createApp(db, origin);
    signer = await signerApp(
      db,
      async () => {
        throw new Error("Shared gas is forbidden");
      },
      operator.address,
      authToken,
      (hash) => operator.signMessage({ message: { raw: hash } }),
    );
    const signerFetch: typeof fetch = async (input, init) => {
      assert.equal(new URL(String(input)).origin, signerOrigin);
      const reply = await signer!.inject({
        method: "POST",
        url: new URL(String(input)).pathname,
        headers: Object.fromEntries(new Headers(init?.headers)),
        payload: String(init?.body),
      });
      return new Response(reply.body, { status: reply.statusCode });
    };
    const launchTime = Number((await client.getBlock()).timestamp);
    await provider.request({
      method: "evm_setNextBlockTimestamp",
      params: [Math.max(launchTime + 1, Math.floor(Date.now() / 1000) - 20)],
    });
    await provider.request({ method: "evm_mine", params: [] });
    const mine = () =>
      provider.request({ method: "hardhat_mine", params: ["0xc", "0x0"] });
    const market = liveMarketStore(db);
    const { poolId } = await readMontraPool(
      client,
      token,
      await client.getBlockNumber({ cacheTime: 0 }),
    );
    await market.query(
      "INSERT INTO markets(token,curve,launched_at,supported,pool_id) VALUES($1,$2,$3,true,$4)",
      [token.toLowerCase(), zeroAddress, launchTime, poolId],
    );
    const refresh = async () => {
      await mine();
      const { number, timestamp, hash } = await client.getBlock({
        blockNumber: (await client.getBlockNumber({ cacheTime: 0 })) - 12n,
      });
      assert(number !== null && hash);
      await market.query(
        "INSERT INTO chain_blocks(number,hash,timestamp) VALUES($1,$2,$3) ON CONFLICT(number) DO NOTHING",
        [number.toString(), hash, Number(timestamp)],
      );
      await market.query(
        "INSERT INTO checkpoints(name,block_number,block_hash) VALUES('pons',$1,$2) ON CONFLICT(name) DO UPDATE SET block_number=$1,block_hash=$2",
        [number.toString(), hash],
      );
      await heartbeat(db, "indexer", true, "In-process fork checkpoint");
      await heartbeat(db, "worker", true, "In-process fork scheduler");
      await heartbeat(
        db,
        "signer",
        true,
        JSON.stringify({
          chainId: chain.id,
          operator: operator.address,
          signingEnabled: true,
          selfFundedSigning: true,
        }),
      );
    };
    const challenge = await api.inject({
      method: "POST",
      url: "/api/auth/challenge",
      headers: { origin },
      payload: { address: owner.address, chainId: chain.id },
    });
    assert.equal(challenge.statusCode, 200, challenge.body);
    const { message, nonce } = challenge.json();
    const authenticated = await api.inject({
      method: "POST",
      url: "/api/auth/verify",
      headers: { origin },
      payload: { nonce, signature: await owner.signMessage({ message }) },
    });
    assert.equal(authenticated.statusCode, 200, authenticated.body);
    const headers = {
      origin,
      cookie:
        authenticated.cookies[0].name + "=" + authenticated.cookies[0].value,
      "x-csrf-token": authenticated.json().csrf,
    };
    const create = await api.inject({
      method: "POST",
      url: "/api/agents",
      headers,
      payload: {
        profile: {
          name: "Fork lifecycle proof",
          description: "Local test",
          avatar: "lime",
        },
        config: {
          ...DEFAULT_CONFIG,
          maxGasWei: parseEther("0.02").toString(),
          maxDailySpendWei: parseEther("0.1").toString(),
          budgetWei: parseEther("0.2").toString(),
          staleAfterSec: 240,
          maxPositions: 1,
        },
      },
    });
    assert.equal(create.statusCode, 201, create.body);
    const id = create.json().id;
    const agent = `/api/agents/${id}`;
    async function post(path: string, payload: object) {
      const result = await api!.inject({
        method: "POST",
        url: `${agent}/${path}`,
        headers,
        payload,
      });
      assert.equal(result.statusCode, 200, result.body);
      return result.json();
    }
    async function ownerAction(action: string, amount?: string) {
      const tx = await post("preview", { action, ...(amount && { amount }) });
      const hash = await forkWallet.sendTransaction({
        to: tx.to,
        data: tx.data,
        value: BigInt(tx.value),
      });
      assert.equal(
        (await client.waitForTransactionReceipt({ hash })).status,
        "success",
      );
      return hash;
    }
    const created = await ownerAction("create-wallet");
    await mine();
    const { wallet } = await post("attach-wallet", { hash: created });
    await ownerAction("fund", parseEther("0.25").toString());
    await ownerAction("resume-wallet");
    await refresh();
    assert.equal(
      (await post("action", { action: "activate" })).status,
      "active",
    );
    await workerOnce(db, signerFetch);
    assert.equal(
      inclusions.size,
      1,
      JSON.stringify(
        (await db.query("SELECT action,reason FROM decisions")).rows,
      ),
    );
    await refresh();
    await workerOnce(db, signerFetch);
    const opened = (
      await api.inject({ method: "GET", url: agent, headers })
    ).json();
    assert.equal(opened.positions.length, 1, JSON.stringify(opened));
    assert.equal(opened.transactions[0].status, "confirmed");
    console.log(
      "Runloom fork: registered, attached, funded and activated agent; engine opened and recorded one Montra position.",
    );
    // Simulate three elapsed minutes in the local position record so the
    // existing Early Bird exit runs without changing chain/worker freshness.
    await db.query("UPDATE positions SET opened_at=$1 WHERE agent_id=$2", [
      new Date(Date.now() - 190000),
      id,
    ]);
    await db.query(
      "UPDATE jobs SET due_at=now(),lease_until=NULL WHERE agent_id=$1",
      [id],
    );
    await refresh();
    await workerOnce(db, signerFetch);
    assert.equal(
      inclusions.size,
      2,
      JSON.stringify(
        (await db.query("SELECT action,reason FROM decisions")).rows,
      ),
    );
    await refresh();
    await workerOnce(db, signerFetch);
    const closed = (
      await api.inject({ method: "GET", url: agent, headers })
    ).json();
    assert.equal(closed.positions.length, 0, JSON.stringify(closed));
    assert.equal(
      closed.transactions.filter((t: any) => t.status === "confirmed").length,
      2,
    );
    assert.equal(await client.getBalance({ address: operator.address }), 0n);
    assert((await client.getBalance({ address: wallet })) > 0n);
    console.log(
      "Runloom fork: strategy sold, both fills reconciled, positions returned to zero and the operator paid no HYPE.",
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of restore) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await api?.close();
    await signer?.close();
    await db.close();
    rpc.close();
  }
}
