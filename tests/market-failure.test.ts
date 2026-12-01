import { it, expect, vi } from "vitest";
import { marketFailure, StaleMarketCheckpoint } from "../server/market-failure";
import { readMarket } from "../server/market-reader";
it("rejects stale data before any state or simulation read and reports the actual blocker", async () => {
  const adapter = {
    client: {
      getBlock: async () => ({
        timestamp: BigInt(Math.floor(Date.now() / 1000) - 38),
      }),
    },
    state: vi.fn(),
  };
  const db = { query: async () => ({ rows: [{ block_number: 42 }] }) };
  await expect(
    readMarket(db as any, adapter as any, {}, "0x0", {
      staleAfterSec: 30,
    } as any),
  ).rejects.toBeInstanceOf(StaleMarketCheckpoint);
  expect(adapter.state).not.toHaveBeenCalled();
  expect(
    marketFailure("market data", new StaleMarketCheckpoint(38, 30)),
  ).toContain("38s exceeds the 30s limit");
});
it("distinguishes simulation from quotes without exposing provider secrets", () => {
  const error = Object.assign(new Error("https://rpc.example/SECRET"), {
    status: 429,
  });
  expect(marketFailure("fresh quote", error)).toContain("fresh quote failed");
  expect(marketFailure("transaction simulation", error)).toContain(
    "transaction simulation failed",
  );
  expect(marketFailure("transaction simulation", error)).not.toContain(
    "SECRET",
  );
});
