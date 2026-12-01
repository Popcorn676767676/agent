import { expect, it, vi } from "vitest";
import { estimateOwnerFee } from "../server/owner-fee";
const call = {
  account: `0x${"11".repeat(20)}`,
  to: `0x${"22".repeat(20)}`,
  data: "0x1234",
  value: 0n,
} as const;
it("prices the exact owner call using Robinhood RPC with bounded buffers", async () => {
  const estimateGas = vi.fn().mockResolvedValue(34601n);
  const c = {
    getChainId: async () => 4663,
    getGasPrice: async () => 20648000n,
    estimateGas,
  };
  const fee = await estimateOwnerFee(c as any, call);
  expect(estimateGas).toHaveBeenCalledWith({ ...call, gasPrice: 25810000n });
  expect(BigInt(fee.gas)).toBe(41522n);
  expect(BigInt(fee.gasPrice)).toBe(25810000n);
  expect(fee.estimatedCostWei).toBe("714441448000");
  expect(BigInt(fee.maximumCostWei)).toBe(41522n * 25810000n);
  expect(fee.expiresAt).toBeGreaterThan(Date.now());
});
it("never supplies invented fees after RPC failure or on another chain", async () => {
  const c = { getChainId: async () => 1, getGasPrice: vi.fn() };
  await expect(estimateOwnerFee(c as any, call)).rejects.toThrow("network");
  expect(c.getGasPrice).not.toHaveBeenCalled();
  await expect(
    estimateOwnerFee(
      {
        getChainId: async () => 4663,
        getGasPrice: async () => {
          throw new Error("offline");
        },
      } as any,
      call,
    ),
  ).rejects.toThrow("offline");
});
