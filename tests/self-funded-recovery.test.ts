import { it, expect, vi, afterEach, beforeEach } from "vitest";
import { encodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { d1Fixture } from "./d1-fixture";
import {
  recoverAgentOperations,
  resumeResolvedAgentOperations,
  hasPendingAgentOperation,
  submitAgentOperation,
} from "../server/self-funded-execution";
import { workerOnce } from "../server/worker";
import { operationHash } from "../shared/self-funded";
import { BundlerFailure } from "../server/agent-bundler";
import { walletAbi } from "../server/pons";
const { bundler, chain } = vi.hoisted(() => ({
  bundler: vi.fn(),
  chain: { getBlockNumber: vi.fn(), getBlock: vi.fn(), readContract: vi.fn() },
}));
vi.mock("../server/readiness", () => ({
  readiness: async () => ({ ready: true, manifest: {} }),
}));
vi.mock("../server/agent-bundler", async (original) => ({
  ...(await original<typeof import("../server/agent-bundler")>()),
  bundlerRpc: bundler,
}));
vi.mock("../server/pons", async (original) => ({
  ...(await original<typeof import("../server/pons")>()),
  rpcClient: () => chain,
  loadManifest: async () => ({
    operator: privateKeyToAccount(`0x${"32".repeat(32)}`).address,
  }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  chain.getBlockNumber.mockResolvedValue(112n);
  chain.getBlock.mockResolvedValue({
    hash: `0x${"aa".repeat(32)}`,
    timestamp: BigInt(Math.floor(Date.now() / 1000)) - 300n,
  });
  chain.readContract.mockResolvedValue(0n);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});
it.each(["active", "paused", "expired", "tampered", "rejected", "known"])(
  "recovers only the same self-funded operation: %s",
  async (scenario) => {
    const { db } = await d1Fixture();
    const signer = privateKeyToAccount(`0x${"32".repeat(32)}`);
    const sender = `0x${"ab".repeat(20)}` as const;
    const operation = {
      sender,
      nonce: "0x0",
      callData: encodeFunctionData({
        abi: walletAbi,
        functionName: "trade",
        args: [
          sender,
          true,
          1n,
          1n,
          BigInt(
            Math.floor(Date.now() / 1000) +
              (scenario === "expired" ? -100 : 100),
          ),
          0n,
          `0x${"00".repeat(32)}`,
        ],
      }),
      callGasLimit: "0x186a0",
      verificationGasLimit: "0x186a0",
      preVerificationGas: "0x10000",
      maxFeePerGas: "0x3e8",
      maxPriorityFeePerGas: "0x1",
      signature: `0x${"11".repeat(64)}1b`,
    };
    const hash = operationHash(operation);
    const signed = {
      ...operation,
      signature: await signer.signMessage({ message: { raw: hash } }),
    };
    if (scenario === "tampered") signed.nonce = "0x1";
    vi.stubEnv("LIVE_TRADING_ENABLED", "true");
    let rejectedCount = 0;
    bundler.mockImplementation(async (method: string) => {
      if (method === "eth_sendUserOperation" && scenario === "known")
        throw new BundlerFailure(200, -32602, "already known");
      if (method === "eth_sendUserOperation" && scenario === "rejected")
        throw new BundlerFailure(200, -32500, rejectedCount++ === 0 ? "AA21 prefund" : "validUntil expired");
      return method === "eth_sendUserOperation" ? hash : null;
    });
    try {
      await db.query(
        "INSERT INTO agents(id,owner,profile,config,status,wallet) VALUES('a','owner','{}','{}',$1,$2)",
        [scenario === "paused" ? "paused" : "active", sender],
      );
      await db.query(
        "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('t','a',1,'agent:1:0','token','buy','signing',$1)",
        [JSON.stringify({ selfFunded: true, operation })],
      );
      await db.query(
        "INSERT INTO signer_requests(idempotency_key,digest,raw_tx,hash) VALUES('agent:1:0','digest',$1,$2)",
        [JSON.stringify(signed), hash],
      );
      if (scenario === "tampered") {
        await expect(recoverAgentOperations(db)).rejects.toThrow("violates");
        expect(bundler).not.toHaveBeenCalled();
        return;
      }
      await recoverAgentOperations(db);
      await recoverAgentOperations(db);
      const sends = bundler.mock.calls.filter(
        ([method]) => method === "eth_sendUserOperation",
      );
      expect(sends).toHaveLength(
        scenario === "rejected"
          ? 2
          : ["active", "known"].includes(scenario)
            ? 1
            : 0,
      );
      for (const [, params] of sends) expect(params[0]).toEqual(signed);
      expect(
        (await db.query("SELECT * FROM signer_requests")).rows,
      ).toHaveLength(1);
      const row = (await db.query("SELECT * FROM transactions WHERE id='t'"))
        .rows[0];
      expect(row.status).toBe(
        scenario === "expired" ? "reorg_review" : "signed",
      );
      expect(row.hash).toBe(hash);
      if (scenario === "rejected") {
        expect(row.intent.firstSubmissionError).toContain("AA21");
        expect(row.intent.lastSubmissionError).toContain("validity window");
      }
      // A bundle transaction hash is shared across agents. Keep the unique
      // operation hash in the indexed column and store its inclusion separately.
      const bundleHash = `0x${"99".repeat(32)}`;
      await db.query(
        "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent,hash) VALUES('other','a',1,'other:1:0','token','buy','confirmed','{}',$1)",
        [bundleHash],
      );
      bundler.mockResolvedValue({ receipt: { transactionHash: bundleHash } });
      await recoverAgentOperations(db);
      const included = (
        await db.query("SELECT * FROM transactions WHERE id='t'")
      ).rows[0];
      expect(included.hash).toBe(hash);
      expect(included.intent.transactionHash).toBe(bundleHash);
      expect(included.status).toBe("submitted");
    } finally {
      await db.close();
    }
  },
);

async function pendingFixture(status = "reorg_review", agentStatus = "active") {
  const { db } = await d1Fixture();
  const sender = `0x${"ab".repeat(20)}` as const;
  const deadline = BigInt(Math.floor(Date.now() / 1000)) - 60n;
  const operation = {
    sender,
    nonce: "0x0",
    callData: encodeFunctionData({
      abi: walletAbi,
      functionName: "trade",
      args: [sender, true, 1n, 1n, deadline, 0n, `0x${"00".repeat(32)}`],
    }),
    callGasLimit: "0x186a0",
    verificationGasLimit: "0x186a0",
    preVerificationGas: "0x10000",
    maxFeePerGas: "0x3e8",
    maxPriorityFeePerGas: "0x1",
    signature: `0x${"11".repeat(64)}1b`,
  };
  chain.getBlock.mockResolvedValue({
    hash: `0x${"aa".repeat(32)}`,
    timestamp: deadline + 1n,
  });
  bundler.mockResolvedValue(null);
  vi.stubEnv("LIVE_TRADING_ENABLED", "true");
  await db.query(
    "INSERT INTO agents(id,owner,profile,config,status,wallet,error) VALUES('a','owner','{}','{}',$1,$2,'Previous agent operation is unresolved')",
    [agentStatus, sender],
  );
  await db.query("INSERT INTO jobs(agent_id) VALUES('a')");
  await db.query(
    "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent,raw_tx,hash) VALUES('t','a',1,'key','token','buy',$1,$2,$3,$4)",
    [
      status,
      JSON.stringify({ selfFunded: true, operation }),
      JSON.stringify(operation),
      operationHash(operation),
    ],
  );
  return { db, operation, deadline };
}

it.each(["signed", "submitted", "reorg_review"])(
  "safely expires %s only with post-deadline confirmed nonce proof",
  async (status) => {
    const { db } = await pendingFixture(status, "error");
    try {
      await db.query(
        "UPDATE transactions SET error='Original bundler rejection' WHERE id='t'",
      );
      await recoverAgentOperations(db);
      const row = (await db.query("SELECT * FROM transactions WHERE id='t'"))
        .rows[0];
      expect(row.status).toBe("expired");
      expect(row.intent.lastSubmissionError).toBe("Original bundler rejection");
      expect(row.intent.expiryProof).toMatchObject({
        blockNumber: "100",
        entryPointNonce: "0",
        walletNonce: "0",
      });
      expect(
        chain.readContract.mock.calls.every(
          ([request]) => request.blockNumber === 100n,
        ),
      ).toBe(true);
      expect(await hasPendingAgentOperation(db, "a")).toBe(false);
      await resumeResolvedAgentOperations(db);
      expect(
        (await db.query("SELECT status,error FROM agents WHERE id='a'"))
          .rows[0],
      ).toEqual({ status: "active", error: null });
      await recoverAgentOperations(db);
      expect(
        bundler.mock.calls.some(
          ([method]) => method === "eth_sendUserOperation",
        ),
      ).toBe(false);
    } finally {
      await db.close();
    }
  },
);

it.each([
  "entry nonce used",
  "trade nonce used",
  "deadline not confirmed",
  "reorg",
  "RPC failed",
  "bundler failed",
])("keeps the lock and never sends again when %s", async (scenario) => {
  const { db, deadline } = await pendingFixture("signed", "error");
  if (scenario === "entry nonce used")
    chain.readContract.mockImplementation(async ({ functionName }) =>
      functionName === "getNonce" ? 1n : 0n,
    );
  if (scenario === "trade nonce used")
    chain.readContract.mockImplementation(async ({ functionName }) =>
      functionName === "nonce" ? 1n : 0n,
    );
  if (scenario === "deadline not confirmed")
    chain.getBlock.mockResolvedValue({ hash: "0xabc", timestamp: deadline });
  if (scenario === "reorg")
    chain.getBlock
      .mockResolvedValueOnce({ hash: "0xabc", timestamp: deadline + 1n })
      .mockResolvedValue({ hash: "0xdef", timestamp: deadline + 1n });
  if (scenario === "RPC failed")
    chain.readContract.mockRejectedValue(new Error("RPC offline"));
  if (scenario === "bundler failed")
    bundler.mockRejectedValue(new Error("HTTP 429"));
  try {
    await recoverAgentOperations(db);
    await resumeResolvedAgentOperations(db);
    expect(await hasPendingAgentOperation(db, "a")).toBe(true);
    expect(
      (await db.query("SELECT status FROM agents WHERE id='a'")).rows[0].status,
    ).toBe("error");
    expect(
      bundler.mock.calls.some(([method]) => method === "eth_sendUserOperation"),
    ).toBe(false);
  } finally {
    await db.close();
  }
});

it.each([
  "paused",
  "archived",
  "edited",
  "different error",
  "another pending",
  "reverted",
])("does not automatically restart %s agents", async (scenario) => {
  const { db } = await pendingFixture(
    "reorg_review",
    ["paused", "archived"].includes(scenario) ? scenario : "error",
  );
  try {
    await recoverAgentOperations(db);
    if (scenario === "edited")
      await db.query("UPDATE agents SET version=2 WHERE id='a'");
    if (scenario === "different error")
      await db.query(
        "UPDATE agents SET error='Transaction reverted. Review before resuming' WHERE id='a'",
      );
    if (scenario === "another pending")
      await db.query(
        "INSERT INTO transactions(id,agent_id,version,idempotency_key,token,side,status,intent) VALUES('u','a',1,'other','token','buy','signed','{}')",
      );
    if (scenario === "reverted")
      await db.query("UPDATE transactions SET status='reverted' WHERE id='t'");
    await resumeResolvedAgentOperations(db);
    expect(
      (await db.query("SELECT status FROM agents WHERE id='a'")).rows[0].status,
    ).not.toBe("active");
  } finally {
    await db.close();
  }
});

it("keeps a late receipt for chain reconciliation even when the operation expired", async () => {
  const { db } = await pendingFixture();
  try {
    const transactionHash = `0x${"99".repeat(32)}`;
    bundler.mockResolvedValue({ receipt: { transactionHash } });
    await recoverAgentOperations(db);
    bundler.mockResolvedValue(null);
    await recoverAgentOperations(db);
    const row = (await db.query("SELECT * FROM transactions WHERE id='t'"))
      .rows[0];
    expect(row.status).toBe("submitted");
    expect(row.intent.transactionHash).toBe(transactionHash);
    expect(chain.readContract).not.toHaveBeenCalled();
  } finally {
    await db.close();
  }
});

it("does not overwrite inclusion discovered while expiry proof was being read", async () => {
  const { db } = await pendingFixture();
  try {
    chain.readContract.mockImplementationOnce(async () => {
      const row = (await db.query("SELECT * FROM transactions WHERE id='t'"))
        .rows[0];
      await db.query(
        "UPDATE transactions SET status='submitted',intent=$1 WHERE id='t'",
        [
          JSON.stringify({
            ...row.intent,
            transactionHash: `0x${"99".repeat(32)}`,
          }),
        ],
      );
      return 0n;
    });
    await recoverAgentOperations(db);
    expect(
      (await db.query("SELECT status FROM transactions WHERE id='t'")).rows[0]
        .status,
    ).toBe("submitted");
  } finally {
    await db.close();
  }
});

it("worker waits for an unresolved operation without putting the active agent in Error or signing again", async () => {
  const { db } = await pendingFixture();
  vi.stubEnv("PONS_RPC_URL", "https://unused.invalid");
  chain.readContract.mockResolvedValue(1n);
  try {
    await workerOnce(db);
    expect(
      (await db.query("SELECT status FROM agents WHERE id='a'")).rows[0].status,
    ).toBe("active");
    const decisions = (
      await db.query("SELECT action,reason FROM decisions WHERE agent_id='a'")
    ).rows;
    expect(decisions).toEqual([
      {
        action: "skip",
        reason: "Waiting for the previous agent operation to be reconciled",
      },
    ]);
    expect((await db.query("SELECT * FROM signer_requests")).rows).toHaveLength(
      0,
    );
    expect(
      (await db.query("SELECT lease_owner FROM jobs WHERE agent_id='a'"))
        .rows[0].lease_owner,
    ).toBe(null);
  } finally {
    await db.close();
  }
});

it("submission rechecks the durable pending lock even if another scan already passed the initial check", async () => {
  const { db, operation } = await pendingFixture();
  try {
    await db.query(
      "UPDATE jobs SET lease_owner='worker',lease_until=now()+interval '120 seconds' WHERE agent_id='a'",
    );
    const agent: any = {
      id: "a",
      version: 1,
      wallet: operation.sender,
      config: { maxGasWei: "9999999999" },
    };
    await expect(
      submitAgentOperation(
        db,
        agent,
        { data: operation.callData },
        { nonce: 0 },
        "worker",
        operation,
      ),
    ).rejects.toThrow("Waiting for the previous");
    expect((await db.query("SELECT * FROM transactions")).rows).toHaveLength(1);
  } finally {
    await db.close();
  }
});
