import { beforeEach, expect, it, vi } from "vitest";
import { encodeFunctionData, decodeFunctionData } from "viem";
import artifact from "../config/self-funded-wallet.json";
const dataFor = (buy: boolean) =>
  encodeFunctionData({
    abi: artifact.abi,
    functionName: "trade",
    args: [
      "0x" + "34".repeat(20),
      buy,
      100n,
      1n,
      BigInt(Math.floor(Date.now() / 1000) + 240),
      0n,
      "0x" + "00".repeat(32),
    ],
  });
const buyData = dataFor(true),
  sellData = dataFor(false);
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  read: vi.fn(),
  fees: vi.fn(),
  estimate: vi.fn(),
  call: vi.fn(),
}));
vi.mock("../server/agent-bundler", async (original) => ({
  ...(await original<typeof import("../server/agent-bundler")>()),
  bundlerRpc: mocks.rpc,
  bundlerFees: mocks.fees,
}));
vi.mock("../server/pons", async (original) => ({
  ...(await original<typeof import("../server/pons")>()),
  rpcClient: () => ({
    readContract: mocks.read,
    estimateGas: mocks.estimate,
    call: mocks.call,
    estimateFeesPerGas: () => {
      throw new Error("Ordinary RPC fees must not be used");
    },
  }),
  loadManifest: vi.fn(),
}));
import { prepareAgentOperation } from "../server/self-funded-execution";
const agent: any = {
  wallet: "0x" + "12".repeat(20),
  config: { maxGasWei: "10000000" },
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.read.mockResolvedValue(0n);
  mocks.estimate.mockResolvedValue(80000n);
  mocks.fees.mockResolvedValue({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n });
  mocks.rpc.mockResolvedValue({
    callGasLimit: "0x186a0",
    verificationGasLimit: "0x186a0",
    preVerificationGas: "0xc350",
  });
});
it("discovers limits at zero fees then estimates the full paid path with bounded headroom", async () => {
  const op = await prepareAgentOperation(agent, buyData);
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(mocks.rpc.mock.calls[0][1][0]).toMatchObject({
    callGasLimit: "0x0",
    verificationGasLimit: "0x0",
    maxFeePerGas: "0x0",
    maxPriorityFeePerGas: "0x0",
  });
  expect(op.maxFeePerGas).toBe("0x2");
  expect(op.maxPriorityFeePerGas).toBe("0x1");
  expect(BigInt(op.callGasLimit)).toBe(120000n);
});
it("does not request the paid pass when conservative gas exceeds the owner cap", async () => {
  await expect(
    prepareAgentOperation({ ...agent, config: { maxGasWei: "1" } }, buyData),
  ).rejects.toThrow("maximum");
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});
it("rejects malformed provider estimates", async () => {
  mocks.rpc.mockResolvedValue({ callGasLimit: "invalid" });
  await expect(prepareAgentOperation(agent, buyData)).rejects.toThrow(
    "Invalid gas estimate",
  );
});
it("does not compound headroom when Rundler echoes nonzero limits", async () => {
  mocks.rpc.mockImplementation(async (_method, [op]) => ({
    callGasLimit: op.callGasLimit === "0x0" ? "0x186a0" : op.callGasLimit,
    verificationGasLimit:
      op.verificationGasLimit === "0x0" ? "0x186a0" : op.verificationGasLimit,
    preVerificationGas: "0xc350",
  }));
  const op = await prepareAgentOperation(agent, buyData);
  expect(BigInt(op.callGasLimit)).toBe(120000n);
  expect(BigInt(op.verificationGasLimit)).toBe(96000n);
  expect(BigInt(op.preVerificationGas)).toBe(60000n);
  expect(mocks.rpc.mock.calls[1][1][0].preVerificationGas).toBe("0x0");
});
it("reuses the gas-priced operation without changing it before durable signing checks", async () => {
  const { submitAgentOperation } =
    await import("../server/self-funded-execution");
  const operation = await prepareAgentOperation(agent, buyData);
  const db: any = {
    transaction: vi.fn(async () => {
      throw new Error("durable permission gate");
    }),
  };
  await expect(
    submitAgentOperation(db, agent, { data: buyData }, {}, "lease", operation),
  ).rejects.toThrow("durable permission gate");
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(db.transaction).toHaveBeenCalledTimes(1);
  db.transaction.mockClear();
  await expect(
    submitAgentOperation(db, agent, { data: "0x5678" }, {}, "lease", operation),
  ).rejects.toThrow("differs");
  expect(db.transaction).not.toHaveBeenCalled();
});

it.each([buyData, sellData])("measures trade validation with paid prefund and verifies the final limits", async (data) => {
  mocks.estimate.mockResolvedValue(80000n);
  mocks.rpc.mockImplementation(async (_method, [op]) => ({
    callGasLimit: op.callGasLimit === "0x0" ? "0x186a0" : op.callGasLimit,
    verificationGasLimit:
      op.verificationGasLimit === "0x0" ? "0x186a0" : op.verificationGasLimit,
    preVerificationGas: "0xc350",
  }));
  const op = await prepareAgentOperation(agent, data);
  expect(BigInt(op.verificationGasLimit)).toBe(96000n);
  expect(mocks.estimate).toHaveBeenCalledTimes(1);
  expect(mocks.call).toHaveBeenCalledTimes(1);
  expect(mocks.call.mock.calls[0][0].gas).toBe(96000n);
  const first: any = decodeFunctionData({
    abi: artifact.abi,
    data: mocks.estimate.mock.calls[0][0].data,
  });
  const final: any = decodeFunctionData({
    abi: artifact.abi,
    data: mocks.call.mock.calls[0][0].data,
  });
  expect(first.args[2]).toBe(800000n);
  expect(final.args[2]).toBe(552000n);
});
it("does not sign or return a sale whose final paid validation fails", async () => {
  mocks.estimate.mockResolvedValue(80000n);
  mocks.call.mockRejectedValue(new Error("paid validation failed"));
  await expect(prepareAgentOperation(agent, sellData)).rejects.toThrow(
    "paid validation failed",
  );
});
it("respects the gas cap after measuring sale validation", async () => {
  mocks.estimate.mockResolvedValue(10000000n);
  await expect(prepareAgentOperation(agent, sellData)).rejects.toThrow(
    "maximum",
  );
  expect(mocks.call).not.toHaveBeenCalled();
});
it("retains measured first-buy storage and prefund costs without a fixed surcharge", async () => {
  mocks.estimate.mockResolvedValue(180000n);
  const operation = await prepareAgentOperation(agent, buyData);
  expect(BigInt(operation.verificationGasLimit)).toBe(216000n);
  expect(mocks.call.mock.calls[0][0].gas).toBe(216000n);
});
