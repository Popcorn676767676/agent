import { expect, it, vi } from "vitest";
import { waitForOwnerConfirmation } from "../src/owner-confirmation";
const hash = "0x" + "ab".repeat(32);
function wallet(status = "0x1", canonical = true, head = "0x16") {
  return {
    request: vi.fn(async ({ method }: any) => {
      if (method === "eth_chainId") return "0x1863d";
      if (method === "eth_getTransactionReceipt")
        return {
          transactionHash: hash,
          status,
          blockNumber: "0xa",
          blockHash: "block-a",
        };
      if (method === "eth_blockNumber") return head;
      if (method === "eth_getBlockByNumber")
        return { hash: canonical ? "block-a" : "block-b" };
      throw new Error(
        "Unexpected request, especially any transaction submission",
      );
    }),
  };
}
it("waits for 12 confirmations and checks the canonical receipt without sending anything", async () => {
  const provider = wallet();
  await waitForOwnerConfirmation(provider, hash, async () => {}, 1);
  expect(provider.request.mock.calls.map(([q]) => q.method)).toEqual([
    "eth_chainId",
    "eth_getTransactionReceipt",
    "eth_blockNumber",
    "eth_getBlockByNumber",
  ]);
});
it("does not accept reverted, orphaned or underconfirmed transactions", async () => {
  await expect(
    waitForOwnerConfirmation(wallet("0x0"), hash, async () => {}, 1),
  ).rejects.toThrow("reverted");
  await expect(
    waitForOwnerConfirmation(wallet("0x1", false), hash, async () => {}, 1),
  ).rejects.toThrow("pending");
  await expect(
    waitForOwnerConfirmation(
      wallet("0x1", true, "0x15"),
      hash,
      async () => {},
      1,
    ),
  ).rejects.toThrow("pending");
});
it("stops on a network change without retrying or submitting transactions", async () => {
  const provider = { request: vi.fn(async () => "0x1") };
  await expect(
    waitForOwnerConfirmation(provider, hash, async () => {}, 1),
  ).rejects.toThrow("Elysium");
  expect(provider.request).toHaveBeenCalledTimes(1);
});
