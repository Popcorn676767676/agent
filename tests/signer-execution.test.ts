import { SELF_FUNDED_REVIEW_ID } from "../server/auto-wallet";
import { it, expect, vi, afterEach } from "vitest";
import { encodeFunctionData, recoverMessageAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { d1Fixture } from "./d1-fixture";
import { config } from "./fixtures";
import { configHash } from "../server/api";
import { signerApp } from "../server/signing-service";
import { walletAbi } from "../server/pons";
import { AGENT_ENTRY_POINT, operationHash } from "../shared/self-funded";
const rpc = vi.hoisted(() => ({
  readContract: vi.fn(),
  call: vi.fn(),
  getBalance: vi.fn(async () => 10n ** 18n),
}));
vi.mock("../server/pons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../server/pons")>()),
  rpcClient: () => rpc,
  loadManifest: async () => ({
    reviewed: true,
    sourceReviewId: "isolated-test",
    selfFundedWalletReviewId: SELF_FUNDED_REVIEW_ID,
    forkTestsPassed: true,
    testnetTestsPassed: true,
    operator: privateKeyToAccount(("0x" + "32".repeat(32)) as any).address,
    contracts: { entryPoint: { address: AGENT_ENTRY_POINT } },
  }),
  PonsAdapter: class {
    async verify() {}
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it("persists one exact agent signature on D1 and never signs a shared-gas transaction", async () => {
  const { db } = await d1Fixture();
  const account = privateKeyToAccount(("0x" + "32".repeat(32)) as any);
  const owner = "0x" + "ab".repeat(20),
    target = "0x" + "cd".repeat(20);
  const id = "cbb20c38-207a-4f15-8c4b-cbdcb4b30663",
    key = id + ":1:0";
  const strategy = config(),
    fingerprint = configHash(strategy);
  const operation = {
    sender: target,
    nonce: "0x0",
    callData: encodeFunctionData({
      abi: walletAbi,
      functionName: "trade",
      args: [
        owner as any,
        true,
        1n,
        1n,
        BigInt(Math.floor(Date.now() / 1000) + 120),
        0n,
        fingerprint,
      ],
    }),
    callGasLimit: "0x186a0",
    verificationGasLimit: "0x186a0",
    preVerificationGas: "0x10000",
    maxFeePerGas: "0x3e8",
    maxPriorityFeePerGas: "0x1",
    signature: "0x" + "11".repeat(64) + "1b",
  };
  vi.stubEnv("LIVE_TRADING_ENABLED", "true");
  rpc.readContract.mockImplementation(
    async ({ functionName }) =>
      (
        ({
          owner,
          operator: account.address,
          configHash: fingerprint,
          paused: false,
          expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
          walletVersion: 4n,
          autoDiscoveryEnabled: true,
          entryPoint: AGENT_ENTRY_POINT,
          getNonce: 0n,
          balanceOf: 0n,
        }) as any
      )[functionName],
  );
  rpc.call.mockResolvedValue({ data: "0x" + "00".repeat(32) });
  const rawSign = vi.fn();
  const sign = vi.fn(async (hash: any) => {
    // Force a definite D1 conflict after signing: retries must reuse the bytes.
    await db.query(
      "INSERT INTO checkpoints VALUES('unrelated-indexer',100,'hash') ON CONFLICT(name) DO UPDATE SET block_number=101",
    );
    return account.signMessage({ message: { raw: hash } });
  });
  const auth = "s".repeat(40);
  const app = await signerApp(db, rawSign, account.address, auth, sign);
  try {
    await db.query(
      "INSERT INTO agents(id,owner,profile,config,status,wallet) VALUES($1,$2,'{}',$3,'active',$4)",
      [id, owner, JSON.stringify(strategy), target],
    );
    await db.query(
      "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('intent',$1,1,$2,$3,'buy','signing',$4)",
      [id, key, owner, JSON.stringify({ selfFunded: true, operation })],
    );
    const request = {
      method: "POST" as const,
      url: "/v1/sign-user-operation",
      headers: { authorization: "Bearer " + auth, "idempotency-key": key },
      payload: { agentId: id, operation },
    };
    rpc.getBalance.mockResolvedValueOnce(0n);
    expect((await app.inject(request)).statusCode).toBe(400);
    expect(sign).not.toHaveBeenCalled();
    rpc.readContract.mockResolvedValueOnce(3n);
    expect((await app.inject(request)).statusCode).toBe(400);
    expect(sign).not.toHaveBeenCalled();
    rpc.call.mockRejectedValueOnce(new Error("simulation failed"));
    expect((await app.inject(request)).statusCode).toBe(409);
    expect(sign).not.toHaveBeenCalled();
    expect((await app.inject(request)).statusCode).toBe(400);
    expect(sign).not.toHaveBeenCalled();
    // A new quote gets a new durable key; the rejected key stays terminal.
    const retryKey = id + ":1:retry:0";
    await db.query(
      "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('retry',$1,1,$2,$3,'buy','signing',$4)",
      [id, retryKey, owner, JSON.stringify({ selfFunded: true, operation })],
    );
    request.headers["idempotency-key"] = retryKey;
    const first = await app.inject(request);
    expect(first.statusCode, first.body).toBe(200);
    const signed = first.json();
    expect(signed.hash).toBe(operationHash(operation));
    expect(
      await recoverMessageAddress({
        message: { raw: signed.hash },
        signature: signed.operation.signature,
      }),
    ).toBe(account.address);
    expect((await app.inject(request)).json()).toEqual(signed);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(
      (
        await app.inject({
          ...request,
          payload: { agentId: id, operation: { ...operation, nonce: "0x1" } },
        })
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ ...request, url: "/v1/sign" })).statusCode).toBe(
      400,
    );
    expect(rawSign).not.toHaveBeenCalled();
    await db.query("DELETE FROM signer_requests");
    rpc.call.mockImplementation(async () => {
      await db.query("UPDATE agents SET status='paused' WHERE id=$1", [id]);
      return { data: "0x" + "00".repeat(32) };
    });
    expect((await app.inject(request)).statusCode).toBe(400);
    expect(sign).toHaveBeenCalledTimes(1);
    expect((await db.query("SELECT * FROM signer_requests")).rows).toHaveLength(
      0,
    );
  } finally {
    await app.close();
    await db.close();
  }
});
