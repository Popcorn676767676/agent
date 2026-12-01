import { it, expect, vi } from "vitest";
import { createLogPacedReadBudget, createReadBudget, rpcReadSpacing } from "../server/rpc-budget";
import { rateLimited } from "../server/history-rpc";

it("throttles log reads independently from regular reads", async () => {
  vi.useFakeTimers();
  vi.stubEnv("PONS_RPC_MIN_SPACING_MS", "200");
  try {
    const started = Date.now();
    const arrivals: { method: string; ms: number }[] = [];
    const request = createLogPacedReadBudget(1100)(async ({ method }) => {
      arrivals.push({ method, ms: Date.now() - started });
    });
    const work = Promise.all([
      request({ method: "eth_getLogs", params: [1] }),
      request({ method: "eth_getLogs", params: [2] }),
      request({ method: "eth_blockNumber" }),
    ]);
    await vi.runAllTimersAsync();
    await work;
    const logs = arrivals.filter(({ method }) => method === "eth_getLogs");
    expect(logs[1].ms - logs[0].ms).toBeGreaterThanOrEqual(1100);
    expect(arrivals.some(({ method, ms }) => method === "eth_blockNumber" && ms < logs[1].ms)).toBe(true);
    expect(rateLimited({ code: -32602, details: '"rate_limited"' })).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
it("validates the configurable public RPC admission interval", () => {
  try {
    vi.stubEnv("PONS_RPC_MIN_SPACING_MS", "250");
    expect(rpcReadSpacing()).toBe(250);
    vi.stubEnv("PONS_RPC_MIN_SPACING_MS", "50");
    expect(rpcReadSpacing()).toBe(50);
    for (const value of ["0", "49", "5001", "NaN", "250.5", "1e3"]) {
      vi.stubEnv("PONS_RPC_MIN_SPACING_MS", value);
      expect(() => rpcReadSpacing()).toThrow("PONS_RPC_MIN_SPACING_MS");
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
it("never reduces a configured slow interval after a rate limit", async () => {
  vi.useFakeTimers();
  try {
    const started = Date.now(),
      times: number[] = [];
    const send = vi.fn(async () => {
      times.push(Date.now() - started);
      if (times.length === 1) throw { status: 429 };
      return true;
    });
    const budget = createReadBudget(undefined, undefined, 3500);
    const work = budget(send)({ method: "eth_call" });
    await vi.runAllTimersAsync();
    await work;
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(3500);
  } finally {
    vi.useRealTimers();
  }
});
it("shares admission and Retry-After across indexer, collector and worker", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.now(),
      calls: number[] = [];
    let limited = true;
    const budget = createReadBudget();
    const send = vi.fn(async () => {
      calls.push(Date.now() - start);
      if (limited) {
        limited = false;
        throw { status: 429, headers: { "retry-after": "3" } };
      }
      return "ok";
    });
    const clients = [budget(send), budget(send), budget(send)];
    const work = Promise.all(
      Array.from({ length: 90 }, (_, i) =>
        clients[i % 3]({ method: "eth_call", params: [i] }),
      ),
    );
    await vi.runAllTimersAsync();
    expect(await work).toHaveLength(90);
    expect(calls).toHaveLength(91);
    expect(calls[1]).toBeGreaterThanOrEqual(3000);
    for (let i = 2; i < calls.length; i++)
      expect(calls[i] - calls[i - 1]).toBeGreaterThanOrEqual(125);
  } finally {
    vi.useRealTimers();
  }
});
it("coalesces only in-flight identical reads, never caches completed state or retries writes", async () => {
  const budget = createReadBudget(
    async () => {},
    () => 100000,
  );
  let finish!: (s: string) => void;
  const send = vi.fn(
    () =>
      new Promise<string>((r) => {
        finish = r;
      }),
  );
  const a = budget(send),
    b = budget(send);
  const first = a({ method: "eth_call", params: [1] }),
    second = b({ method: "eth_call", params: [1] });
  await new Promise((r) => setImmediate(r));
  expect(send).toHaveBeenCalledTimes(1);
  finish("value");
  expect(await first).toBe("value");
  expect(await second).toBe("value");
  const fail = vi.fn(async () => {
    throw { status: 429 };
  });
  await expect(
    budget(fail)({ method: "eth_sendRawTransaction" }),
  ).rejects.toEqual({ status: 429 });
  expect(fail).toHaveBeenCalledTimes(1);
});
it("prioritizes index progress without starving queued observations", async () => {
  vi.useFakeTimers();
  try {
    const order: string[] = [];
    const budget = createReadBudget();
    const low = budget(async (a) => {
      order.push(a.params[0]);
      return true;
    });
    const high = budget(async (a) => {
      order.push(a.params[0]);
      return true;
    }, 1);
    const work = [
      ...Array.from({ length: 4 }, (_, i) =>
        low({ method: "eth_call", params: ["low" + i] }),
      ),
      ...Array.from({ length: 12 }, (_, i) =>
        high({ method: "eth_getBlockByNumber", params: ["high" + i] }),
      ),
    ];
    await vi.runAllTimersAsync();
    await Promise.all(work);
    expect(order[0]).toBe("low0");
    expect(order[1]).toBe("high0");
    expect(order[9]).toBe("low1");
    expect(order.filter((s) => s.startsWith("low"))).toEqual([
      "low0",
      "low1",
      "low2",
      "low3",
    ]);
  } finally {
    vi.useRealTimers();
  }
});
