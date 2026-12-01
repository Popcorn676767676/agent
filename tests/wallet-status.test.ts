import { describe, expect, it, vi } from "vitest";
import { keccak256, toHex } from "viem";
import { readWalletStatus } from "../server/wallet-status";
import { canonical } from "../shared/canonical";
import { DEFAULT_CONFIG, type Agent } from "../shared/config";
const owner = "0x0000000000000000000000000000000000000001";
const operator = "0x0000000000000000000000000000000000000002";
const token = "0x0000000000000000000000000000000000000003";
const agent = { owner, wallet: owner, config: DEFAULT_CONFIG } as Agent;
function fixture(overrides: Record<string, unknown> = {}, balance = 0n) {
  const values: Record<string, unknown> = {
    owner,
    operator,
    paused: false,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 3600),
    configHash: keccak256(toHex(canonical(agent.config))),
    markets: [true, 10n, 20n, 30n],
    ...overrides,
  };
  return {
    getChainId: vi.fn(async () => 4663),
    getBlockNumber: vi.fn(async () => 100n),
    getBlock: vi.fn(async () => ({ hash: "canonical" })),
    getBalance: vi.fn(async () => balance),
    readContract: vi.fn(async (q: any) => values[q.functionName]),
  };
}
describe("confirmed wallet setup", () => {
  it("funds the full budget for a new agent instead of one purchase", async () => {
    const draft = { ...agent, status: "draft", config: { ...agent.config,
      orderWei: "200000000000000", budgetWei: "1000000000000000" } } as Agent;
    const status = await readWalletStatus(fixture() as any, draft, operator);
    expect(status.minimumBalance).toBe("1000000000000000");
    expect(status.fundingShortfall).toBe("1000000000000000");
    expect(status.funded).toBe(false);
    const partial = await readWalletStatus(fixture({}, 400000000000000n) as any, draft, operator);
    expect(partial.fundingShortfall).toBe("600000000000000");
    expect(partial.funded).toBe(false);
  });
  it("counts the agent's existing gas deposit toward the initial total budget", async () => {
    const { AGENT_ENTRY_POINT } = await import("../shared/self-funded");
    const draft = { ...agent, status: "draft" } as Agent;
    const deposit = 100000000000000n;
    const balance = BigInt(draft.config.budgetWei) - deposit;
    const status = await readWalletStatus(fixture({walletVersion: 4n,
      autoDiscoveryEnabled: true, entryPoint: AGENT_ENTRY_POINT, balanceOf: deposit}, balance) as any, draft, operator);
    expect(status.fundingShortfall).toBe("0");
    expect(status.funded).toBe(true);
  });
  it("does not require the full original deposit again when resuming", async () => {
    const status = await readWalletStatus(fixture({}, 400000000000000n) as any,
      { ...agent, status: "paused", config: { ...agent.config,
        orderWei: "200000000000000", budgetWei: "1000000000000000" } } as Agent, operator);
    expect(status.funded).toBe(true);
    expect(status.fundingShortfall).toBe("0");
  });
  it.each([3n, 4n])(
    "preserves the gas deposit and withdrawal total for wallet version %s",
    async (version) => {
      const { AGENT_ENTRY_POINT } = await import("../shared/self-funded");
      const s = await readWalletStatus(
        fixture(
          {
            walletVersion: version,
            autoDiscoveryEnabled: true,
            entryPoint: AGENT_ENTRY_POINT,
            balanceOf: 55n,
          },
          100n,
        ) as any,
        agent,
        operator,
      );
      expect(s.selfFunded).toBe(true);
      expect(s.gasDeposit).toBe("55");
      expect(s.withdrawableETH).toBe("155");
      expect(s.executionProblem === null).toBe(version === 4n);
    },
  );
  it("never queries the shared operator balance", async () => {
    const c = fixture({}, 10n ** 18n);
    c.getBalance.mockImplementation(async (...args: any[]) => {
      if (args[0].address === operator)
        throw new Error("Shared operator has no funds");
      return 10n ** 18n;
    });
    expect(await readWalletStatus(c as any, agent, operator)).toMatchObject({
      funded: true,
      fundingShortfall: "0",
    });
    expect(c.getBalance).toHaveBeenCalledTimes(1);
  });
  it("recognizes completed policy after reload without a locally saved transaction", async () => {
    const c = fixture();
    const status = await readWalletStatus(c as any, agent, operator, token);
    expect(status).toMatchObject({
      policyApproved: true,
      paused: false,
      funded: false,
      balance: "0",
      blockNumber: "88",
      market: { allowed: true, minBuy: "10" },
    });
    const minimum =
      BigInt(DEFAULT_CONFIG.orderWei) +
      BigInt(DEFAULT_CONFIG.maxGasWei) +
      (BigInt(DEFAULT_CONFIG.budgetWei) * BigInt(DEFAULT_CONFIG.reserveBps)) /
        10000n;
    expect(status.minimumBalance).toBe(minimum.toString());
    expect(status.fundingShortfall).toBe(minimum.toString());
    for (const [request] of c.readContract.mock.calls)
      expect(request.blockNumber).toBe(88n);
  });
  it.each([
    { operator: owner },
    { owner: operator },
    { configHash: "0xwrong" },
    { expiry: 0n },
  ])(
    "does not mark mismatched or expired permissions as approved: case %#",
    async (overrides) => {
      expect(
        (await readWalletStatus(fixture(overrides) as any, agent, operator))
          .policyApproved,
      ).toBe(false);
    },
  );
  it("requires the protected reserve in addition to an order", async () => {
    const c = fixture(
      {},
      BigInt(DEFAULT_CONFIG.orderWei) + BigInt(DEFAULT_CONFIG.maxGasWei),
    );
    expect((await readWalletStatus(c as any, agent, operator)).funded).toBe(
      false,
    );
  });
  it("never reports a reorged snapshot or a different network as confirmed", async () => {
    const c = fixture();
    c.getBlock.mockResolvedValueOnce({ hash: "old" });
    await expect(readWalletStatus(c as any, agent, operator)).rejects.toThrow(
      "Chain changed",
    );
    c.getChainId.mockResolvedValue(1);
    await expect(readWalletStatus(c as any, agent, operator)).rejects.toThrow(
      "Wrong RPC",
    );
  });
});
