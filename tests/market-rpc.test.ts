import { expect, it, vi } from "vitest";
import { pacedMarketReads } from "../server/market-rpc";

it("paces concurrent observation starts without waiting for a slow response", async () => {
  vi.useFakeTimers();
  try {
    const starts: number[] = [];
    let finish!: (value: string) => void;
    const request = vi.fn(async () => {
      starts.push(Date.now());
      if (starts.length === 1)
        return new Promise<string>((r) => {
          finish = r;
        });
      return "ok";
    });
    const read = pacedMarketReads(request);
    const first = read({ method: "eth_call" });
    const second = read({ method: "eth_getCode" });
    const third = read({ method: "eth_getBlockByNumber" });
    await vi.advanceTimersByTimeAsync(200);
    expect(await second).toBe("ok");
    expect(await third).toBe("ok");
    expect(starts.map((at) => at - starts[0])).toEqual([0, 100, 200]);
    finish("first");
    expect(await first).toBe("first");
  } finally {
    vi.useRealTimers();
  }
});

it("shares rate-limit cooldown, bounds retries and rejects transaction methods", async () => {
  vi.useFakeTimers();
  try {
    const starts: number[] = [];
    const request = vi.fn(async () => {
      starts.push(Date.now());
      if (starts.length === 1) throw { status: 429 };
      return "ok";
    });
    const read = pacedMarketReads(request);
    const first = read({ method: "eth_call" });
    const second = read({ method: "eth_chainId" });
    await vi.advanceTimersByTimeAsync(2200);
    expect(await first).toBe("ok");
    expect(await second).toBe("ok");
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(2000);
    await expect(read({ method: "eth_sendRawTransaction" })).rejects.toThrow(
      "only permits reads",
    );
    expect(request).toHaveBeenCalledTimes(3);
    const failed = vi.fn(async () => {
      throw { status: 429 };
    });
    const rejection = expect(
      pacedMarketReads(failed)({ method: "eth_call" }),
    ).rejects.toEqual({ status: 429 });
    await vi.advanceTimersByTimeAsync(15000);
    await rejection;
    expect(failed).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
