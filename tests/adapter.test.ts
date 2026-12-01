import { describe, it, expect, vi } from "vitest";
import {
  quoteBuy,
  quoteSell,
  rateMinimum,
  PonsAdapter,
  type CurveState,
} from "../server/pons";
it("aggregates curve reads at the exact block and rejects partial results", async () => {
  const token = "0x0000000000000000000000000000000000000001";
  const curve = "0x0000000000000000000000000000000000000002";
  const recipient = "0x0000000000000000000000000000000000000003";
  const multicall = vi
    .fn()
    .mockResolvedValue([[100n, 200n], 150n, 10n, 20n, 30n, 40n, false]);
  const adapter = new PonsAdapter({
    readContract: async () => ({
      exists: true,
      token,
      curve,
      pairToken: "0x0000000000000000000000000000000000000000",
      phase: 0,
    }),
    multicall,
  } as any);
  const result = await adapter.state(token, recipient, 123n);
  expect(result.curve).toMatchObject({
    quoteReserve: 100n,
    tokenReserve: 200n,
    snipeBps: 30n,
    realReserve: 40n,
    ready: false,
  });
  expect(multicall.mock.calls[0][0]).toMatchObject({
    deployless: true,
    allowFailure: false,
    blockNumber: 123n,
  });
  expect(multicall.mock.calls[0][0].contracts[4]).toMatchObject({
    address: curve,
    args: [recipient],
  });
  multicall.mockRejectedValue(new Error("one subcall reverted"));
  await expect(adapter.state(token, recipient, 123n)).rejects.toThrow(
    "subcall reverted",
  );
});
const state = (): CurveState => ({
  quoteReserve: 1000000n,
  tokenReserve: 1000000000n,
  sellable: 900000000n,
  feeBps: 100n,
  creatorTaxBps: 200n,
  snipeBps: 0n,
  realReserve: 900000n,
  ready: false,
});
describe("PONS integer quote semantics", () => {
  it("applies separate fee floors before a buy", () => {
    const q = quoteBuy(state(), 10000n);
    expect(q.output).toBe((9700n * 1000000000n) / 1009700n);
    expect(q.fees).toBe(300n);
  });
  it("caps recipient tax and never assumes exemption", () => {
    expect(quoteBuy({ ...state(), snipeBps: 9900n }, 10000n).output).toBe(
      (100n * 1000000000n) / 1000100n,
    );
  });
  it("clamps partial fill and refunds requested spend", () => {
    const q = quoteBuy({ ...state(), sellable: 1000n }, 10000n);
    expect(q.output).toBe(1000n);
    expect(q.refund).toBeGreaterThan(0n);
    expect(q.spent + q.refund).toBe(10000n);
    const minimum = rateMinimum(q.output, 10000n, q.spent, 100);
    expect(q.spent * minimum <= 10000n * q.output).toBe(true);
  });
  it("charges sell fees on output and checks real reserves", () => {
    const gross = (10000n * 1000000n) / 1000010000n;
    expect(quoteSell(state(), 10000n).output).toBe(
      gross - gross / 100n - gross / 50n,
    );
    expect(() => quoteSell({ ...state(), realReserve: 0n }, 100000n)).toThrow();
  });
  it("refuses curve-complete sells and zero numerical outputs", () => {
    expect(() => quoteSell({ ...state(), ready: true }, 1n)).toThrow();
    expect(() => quoteBuy({ ...state(), tokenReserve: 1n }, 1n)).toThrow();
    expect(() => quoteBuy({ ...state(), feeBps: 10000n }, 1n)).toThrow();
  });
  it("amount arithmetic respects raw quote units rather than dollar values", () => {
    const q6 = quoteBuy({ ...state(), quoteReserve: 1000000n }, 100000n);
    const q18 = quoteBuy(
      { ...state(), quoteReserve: 1000000000000000000n },
      100000000000000000n,
    );
    expect(q6.output).toBe(q18.output);
  });
  it("rejects legacy provenance and custom quote launches", async () => {
    for (const record of [
      { exists: false },
      {
        exists: true,
        token: "0x0000000000000000000000000000000000000001",
        pairToken: "0x0000000000000000000000000000000000000002",
      },
    ]) {
      const a = new PonsAdapter({ readContract: async () => record } as any);
      await expect(
        a.state(
          "0x0000000000000000000000000000000000000001",
          "0x0000000000000000000000000000000000000003",
        ),
      ).rejects.toThrow();
    }
  });
  it("routes pool, transition and recovery by authoritative phase", async () => {
    for (const [phase, expected] of [
      [1, "transition"],
      [2, "pool"],
      [3, "recovery"],
    ] as const) {
      const a = new PonsAdapter({
        readContract: async () => ({
          exists: true,
          token: "0x0000000000000000000000000000000000000001",
          pairToken: "0x0000000000000000000000000000000000000000",
          phase,
        }),
      } as any);
      expect(
        (
          await a.state(
            "0x0000000000000000000000000000000000000001",
            "0x0000000000000000000000000000000000000003",
          )
        ).phase,
      ).toBe(expected);
    }
  });
});
