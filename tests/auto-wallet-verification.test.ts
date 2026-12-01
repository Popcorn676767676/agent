import { SELF_FUNDED_REVIEW_ID } from "../server/auto-wallet";
import { AGENT_ENTRY_POINT } from "../shared/self-funded";
import { expect, it, vi } from "vitest";
import {
  autoDeployment,
  autoWalletMode,
  requireSelfFundedReview,
  verifyAutoCreation,
} from "../server/auto-wallet";
import { DEFAULT_CONFIG, type Agent } from "../shared/config";
import type { VerifiedManifest } from "../server/pons";
const owner = "0x0000000000000000000000000000000000000001",
  target = "0x0000000000000000000000000000000000000002",
  hash = `0x${"ab".repeat(32)}` as const;
const a = { id: "agent-one", owner, config: DEFAULT_CONFIG } as Agent;
const m = {
  operator: target,
  v4Executor: target,
  contracts: {
    quoter: { address: target },
    entryPoint: { address: AGENT_ENTRY_POINT },
  },
  selfFundedWalletReviewId: SELF_FUNDED_REVIEW_ID,
} as unknown as VerifiedManifest;
const at = 1800000000,
  expiry = at + 7 * 86400;
const receipt = {
  status: "success",
  contractAddress: target,
  to: null,
  blockNumber: 100n,
  blockHash: "canonical",
};
function fixture() {
  return {
    getTransaction: vi.fn(async () => ({
      to: null,
      from: owner,
      value: 0n,
      input: autoDeployment(a, m, expiry),
    })),
    getBlock: vi.fn(async () => ({ hash: "canonical", timestamp: BigInt(at) })),
    call: vi.fn(async () => ({ data: "0x6001" })),
    getCode: vi.fn(async () => "0x6001"),
  };
}
it("binds a direct deployment to exact owner, agent identity, settings and runtime", async () => {
  expect(await verifyAutoCreation(fixture() as any, a, m, hash, receipt)).toBe(
    target,
  );
});
it("retains exact v3 creation verification for old receipts but requires the current review for new wallets", async () => {
  const c = fixture();
  c.getTransaction.mockResolvedValue({
    to: null,
    from: owner,
    value: 0n,
    input: autoDeployment(a, m, expiry, 3),
  });
  expect(await verifyAutoCreation(c as any, a, m, hash, receipt)).toBe(target);
  expect(() =>
    requireSelfFundedReview({
      ...m,
      selfFundedWalletReviewId: "previous-v3-review",
    }),
  ).toThrow("review");
});
it("rejects a copied deployment for a different agent or edited settings", async () => {
  await expect(
    verifyAutoCreation(
      fixture() as any,
      { ...a, id: "agent-two" },
      m,
      hash,
      receipt,
    ),
  ).rejects.toThrow("settings");
  await expect(
    verifyAutoCreation(
      fixture() as any,
      { ...a, config: { ...DEFAULT_CONFIG, maxPositions: 4 } },
      m,
      hash,
      receipt,
    ),
  ).rejects.toThrow("settings");
});
it("rejects foreign senders, noncanonical receipts and substituted runtime", async () => {
  const c = fixture();
  c.getTransaction.mockResolvedValue({
    ...(await c.getTransaction()),
    from: target,
  });
  await expect(
    verifyAutoCreation(c as any, a, m, hash, receipt),
  ).rejects.toThrow("transaction");
  await expect(
    verifyAutoCreation(fixture() as any, a, m, hash, {
      ...receipt,
      blockHash: "orphan",
    }),
  ).rejects.toThrow("canonical");
  const d = fixture();
  d.getCode.mockResolvedValue("0x6002");
  await expect(
    verifyAutoCreation(d as any, a, m, hash, receipt),
  ).rejects.toThrow("runtime");
});
it("missing legacy getters and revoked discovery never widen token permissions", async () => {
  const c = {
    readContract: vi.fn(async ({ functionName }: any) => {
      if (functionName === "walletVersion") return 2n;
      return false;
    }),
  };
  expect(await autoWalletMode(c as any, target)).toEqual({
    version: 2,
    automatic: false,
  });
  c.readContract.mockRejectedValue(new Error("missing getter"));
  expect(await autoWalletMode(c as any, target)).toEqual({
    version: 1,
    automatic: false,
  });
});
it("never converts an RPC outage into a legacy-wallet migration requirement", async () => {
  const { autoWalletMode } = await import("../server/auto-wallet");
  for (const error of [
    { status: 429 },
    { status: 503 },
    { name: "TimeoutError" },
  ]) {
    await expect(
      autoWalletMode(
        {
          readContract: async () => {
            throw error;
          },
        } as any,
        "0x0000000000000000000000000000000000000001",
      ),
    ).rejects.toEqual(error);
  }
});
