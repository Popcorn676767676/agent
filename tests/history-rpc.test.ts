import { expect, it, vi } from "vitest";
import {
  pacedHistoryReads,
  rateLimited,
  historyRpcClient,
  liveHistoryReads,
  retryAfterMs,
  fallbackLogReads,
  IndexRpcError,
  fallbackContractReads,
  withElysiumLogFallback,
} from "../server/history-rpc";
import { serviceFailure } from "../server/service-diagnostics";
it("uses fallback Elysium logs only when bounded ranges share both canonical endpoints", async () => {
  const failure = { status: 429 };
  const primary = {
    getLogs: vi.fn().mockRejectedValue(failure),
    getBlock: vi.fn().mockResolvedValue({ hash: "0x11" }),
  };
  const fallback = {
    getChainId: vi.fn().mockResolvedValue(99901),
    getBlock: vi.fn().mockResolvedValue({ hash: "0x11" }),
    getLogs: vi.fn().mockResolvedValue([]),
  };
  const client = withElysiumLogFallback(primary as any, fallback as any);
  const range = { fromBlock: 10n, toBlock: 20n };
  await expect(client.getLogs(range)).resolves.toEqual([]);
  expect(fallback.getLogs).toHaveBeenCalledWith(range);
  expect(fallback.getBlock.mock.calls).toEqual([[{ blockNumber: 10n }], [{ blockNumber: 20n }], [{ blockNumber: 20n }]]);

  fallback.getBlock.mockResolvedValueOnce({ hash: "0x22" });
  await expect(client.getLogs({ fromBlock: 21n, toBlock: 30n })).rejects.toBe(failure);
  await expect(client.getLogs({ fromBlock: "latest", toBlock: "latest" })).rejects.toBe(failure);
  expect(fallback.getLogs).toHaveBeenCalledTimes(1);
});

it("routes only index contract reads to an optional archive provider and keeps writes forbidden", async () => {
  const calls: {url:string; method:string}[]=[];
  vi.stubGlobal("fetch",vi.fn(async (url,options)=>{
    const payload=JSON.parse(options.body);const batch=Array.isArray(payload)?payload:[payload];
    const results=batch.map((item:any)=>{calls.push({url:String(url),method:item.method});return {jsonrpc:"2.0",id:item.id,result:item.method==='eth_getLogs'?[]:'0x1'};});
    return Response.json(Array.isArray(payload)?results:results[0]);
  }));
  try {
    const client=historyRpcClient('https://logs.example',true,'https://state.example','https://archive.example');
    await client.request({method:'eth_call',params:[{to:'0x0000000000000000000000000000000000000001',data:'0x'},'0x123']});
    await client.request({method:'eth_blockNumber'});
    await client.request({method:'eth_getLogs',params:[{fromBlock:'0x1',toBlock:'0x2'}]});
    expect(calls).toEqual([{url:'https://archive.example/',method:'eth_call'},{url:'https://state.example/',method:'eth_blockNumber'},{url:'https://logs.example/',method:'eth_getLogs'}]);
    await expect(client.request({method:'eth_sendRawTransaction',params:['0x01']})).rejects.toThrow('only permits');
    expect(calls).toHaveLength(3);
  }finally{vi.unstubAllGlobals();}
});

it("overlaps bounded fallback reads without returning partial ranges", async () => {
  let inFlight = 0,
    maximum = 0;
  const read = fallbackLogReads(
    async () => {
      throw { status: 429 };
    },
    async (q) => {
      maximum = Math.max(maximum, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return [q.params[0].fromBlock];
    },
  );
  const result = await read({
    method: "eth_getLogs",
    params: [{ fromBlock: "0x1", toBlock: "0x64" }],
  });
  expect(maximum).toBe(4);
  expect(result).toHaveLength(10);
  expect(result[0]).toBe("0x1");
  expect(result[9]).toBe("0x5b");
});

it("fails over only rate-limited contract reads and preserves their exact parameters", async () => {
  vi.useFakeTimers();
  try {
    const primary = vi.fn().mockRejectedValue({ status: 429 });
    const secondary = vi.fn().mockResolvedValue("0x1234");
    const read = fallbackContractReads(primary, secondary);
    const query = {
      method: "eth_call",
      params: [{ to: "0x1234", data: "0x5678" }, "0x123"],
    };
    expect(await read(query)).toBe("0x1234");
    expect(secondary).toHaveBeenCalledWith(query);
    await read(query);
    expect(primary).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30000);
    primary.mockResolvedValue("0xabc");
    expect(await read(query)).toBe("0xabc");
    await expect(read({ method: "eth_sendRawTransaction" })).rejects.toThrow(
      "only permits",
    );
    const revert = fallbackContractReads(
      vi.fn().mockRejectedValue(new Error("revert")),
      secondary,
    );
    await expect(revert(query)).rejects.toThrow("revert");
    secondary.mockRejectedValue(new Error("unavailable"));
    const down = fallbackContractReads(
      vi.fn().mockRejectedValue({ status: 429 }),
      secondary,
    );
    await expect(down(query)).rejects.toThrow("unavailable");
  } finally {
    vi.useRealTimers();
  }
});

it("does not amplify a rate-limited header batch with individual requests", async () => {
  const single = vi.fn();
  const read = liveHistoryReads(
    vi.fn().mockRejectedValue({ status: 429 }),
    single,
  );
  await expect(read({ method: "eth_getBlockByNumber" })).rejects.toMatchObject({
    status: 429,
  });
  expect(single).not.toHaveBeenCalled();
});

it("splits fallback logs at ten blocks, preserves filters and cools down the primary", async () => {
  vi.useFakeTimers();
  try {
    const primary = vi
      .fn()
      .mockRejectedValue({ status: 429, headers: { "retry-after": "60" } });
    const fallback = vi.fn(async (args: any) => [args.params[0].fromBlock]);
    const read = fallbackLogReads(primary, fallback);
    const filter = {
      fromBlock: "0x64",
      toBlock: "0x7c",
      address: ["token"],
      topics: [["swap"]],
    };
    expect(await read({ method: "eth_getLogs", params: [filter] })).toEqual([
      "0x64",
      "0x6e",
      "0x78",
    ]);
    expect(fallback.mock.calls.map(([q]) => q.params[0])).toEqual([
      { ...filter, toBlock: "0x6d" },
      { ...filter, fromBlock: "0x6e", toBlock: "0x77" },
      { ...filter, fromBlock: "0x78" },
    ]);
    await read({ method: "eth_getLogs", params: [filter] });
    expect(primary).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60000);
    primary.mockResolvedValue([]);
    expect(await read({ method: "eth_getLogs", params: [filter] })).toEqual([]);
    expect(primary).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("fails closed on partial fallback results and does not mask unrelated errors", async () => {
  const primary = vi.fn().mockRejectedValue({ status: 429 });
  const secondary = vi
    .fn()
    .mockResolvedValueOnce(["log"])
    .mockRejectedValue(new Error("offline"));
  const read = fallbackLogReads(primary, secondary);
  await expect(
    read({
      method: "eth_getLogs",
      params: [{ fromBlock: "0x1", toBlock: "0x14" }],
    }),
  ).rejects.toThrow("offline");
  await expect(read({ method: "eth_sendRawTransaction" })).rejects.toThrow(
    "only permits",
  );
  await expect(
    read({
      method: "eth_getLogs",
      params: [{ fromBlock: "latest", toBlock: "latest" }],
    }),
  ).rejects.toThrow("explicit");
  const invalid = fallbackLogReads(
    vi.fn().mockRejectedValue(new Error("bad filter")),
    secondary,
  );
  await expect(
    invalid({
      method: "eth_getLogs",
      params: [{ fromBlock: "0x1", toBlock: "0x2" }],
    }),
  ).rejects.toThrow("bad filter");
  expect(secondary).toHaveBeenCalledTimes(2);
});

it("identifies failing RPC roles and methods without logging URLs or keys", () => {
  const error = new IndexRpcError("history", "eth_getLogs", {
    status: 429,
    message: "https://secret.test/key",
  });
  expect(serviceFailure(error)).toBe(
    "rate-limit, index-rpc-history, eth_getLogs, http-429",
  );
});

it("falls back to individual header reads when a gateway drops a batch response", async () => {
  const batch = vi
    .fn()
    .mockRejectedValue(new TypeError("Missing batch response"));
  const single = vi.fn().mockResolvedValue("header");
  const read = liveHistoryReads(batch, single);
  expect(
    await read({ method: "eth_getBlockByNumber", params: ["0x1", false] }),
  ).toBe("header");
  expect(await read({ method: "eth_getLogs", params: [] })).toBe("header");
  expect(batch).toHaveBeenCalledTimes(1);
  expect(single).toHaveBeenCalledTimes(2);
  single.mockRejectedValue(new Error("RPC unavailable"));
  await expect(read({ method: "eth_getBlockByNumber" })).rejects.toThrow(
    "RPC unavailable",
  );
});

it("routes only log reads to the paced history endpoint", async () => {
  const headers = vi.fn().mockResolvedValue("header");
  const state = vi.fn().mockResolvedValue("state");
  const logs = vi.fn().mockResolvedValue("logs");
  const read = liveHistoryReads(headers, state, logs);
  expect(await read({ method: "eth_getLogs" })).toBe("logs");
  expect(await read({ method: "eth_call" })).toBe("state");
  expect(await read({ method: "eth_getBlockByNumber" })).toBe("header");
  for (const forbidden of [
    "eth_sendRawTransaction",
    "eth_sendTransaction",
    "personal_sign",
  ])
    await expect(read({ method: forbidden })).rejects.toThrow("only permits");
  expect(headers).toHaveBeenCalledTimes(1);
  expect(state).toHaveBeenCalledTimes(1);
  expect(logs).toHaveBeenCalledTimes(1);
});

it("batches concurrent live reads in groups of ten and never permits transaction submission", async () => {
  const batches: any[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options) => {
      const batch = JSON.parse(options.body);
      batches.push(batch);
      return Response.json(
        batch.map((item: any) => ({
          jsonrpc: "2.0",
          id: item.id,
          result: "0x1",
        })),
      );
    }),
  );
  try {
    const client = historyRpcClient("https://rpc.test", true);
    await Promise.all(
      Array.from({ length: 11 }, (_, i) =>
        client.request({
          method: "eth_getBlockByNumber",
          params: [`0x${i.toString(16)}`, false],
        }),
      ),
    );
    expect(batches.every((b) => b.length <= 10)).toBe(true);
    expect(batches.flat()).toHaveLength(11);
    await expect(
      client.request({ method: "eth_sendRawTransaction", params: ["0x1234"] }),
    ).rejects.toThrow("only permits");
    expect(batches.flat()).toHaveLength(11);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("serializes history reads and backs off only on explicit rate limits", async () => {
  let active = 0,
    peak = 0;
  const pauses: number[] = [];
  const request = vi.fn(async () => {
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    if (request.mock.calls.length === 1) throw { cause: { code: 429 } };
    return "ok";
  });
  const read = pacedHistoryReads(request, async (ms) => {
    pauses.push(ms);
  });
  expect(
    await Promise.all([
      read({ method: "eth_getLogs" }),
      read({ method: "eth_blockNumber" }),
    ]),
  ).toEqual(["ok", "ok"]);
  expect(peak).toBe(1);
  expect(pauses).toEqual([250, 2000, 500]);
  await expect(
    read({ method: "eth_sendRawTransaction", params: ["private"] }),
  ).rejects.toThrow("only permits");
  expect(request).toHaveBeenCalledTimes(3);
});

it("honors Retry-After seconds and dates through nested transport errors", () => {
  expect(
    retryAfterMs({ cause: { headers: new Headers({ "Retry-After": "7" }) } }),
  ).toBe(7000);
  expect(
    retryAfterMs(
      { headers: { "Retry-After": "Mon, 19 Oct 2026 12:00:10 GMT" } },
      Date.parse("2026-10-19T12:00:00Z"),
    ),
  ).toBe(10000);
  expect(retryAfterMs({ headers: { "retry-after": "invalid" } })).toBe(0);
  expect(rateLimited(new Error("rate limit exceeded"))).toBe(true);
  expect(rateLimited({ code: -32005, details: "this RPC is busy; try again in a second" })).toBe(true);
  expect(rateLimited({ code: -32005, details: "response size limit exceeded" })).toBe(false);
});

it("keeps a shared cooldown after exhausted retries, then recovers gradually", async () => {
  vi.useFakeTimers();
  try {
    const request = vi
      .fn()
      .mockRejectedValue({ status: 429, headers: { "retry-after": "30" } });
    const read = pacedHistoryReads(request, undefined, 500);
    const failed = expect(
      read({ method: "eth_getLogs" }),
    ).rejects.toMatchObject({ status: 429 });
    await vi.runAllTimersAsync();
    await failed;
    expect(request).toHaveBeenCalledTimes(4);
    request.mockResolvedValue("ok");
    const next = read({ method: "eth_getLogs" });
    await vi.advanceTimersByTimeAsync(29999);
    expect(request).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toBe("ok");
    const pauses: number[] = [];
    const intermittent = vi
      .fn()
      .mockRejectedValueOnce({ status: 429 })
      .mockResolvedValue("ok");
    const adaptive = pacedHistoryReads(
      intermittent,
      async (ms) => {
        pauses.push(ms);
      },
      500,
    );
    for (let i = 0; i < 10; i++) await adaptive({ method: "eth_getLogs" });
    expect(pauses.slice(0, 3)).toEqual([500, 2000, 1000]);
    expect(pauses.at(-1)).toBe(800);
  } finally {
    vi.useRealTimers();
  }
});

it("bounds retries, preserves failures and recovers the queue", async () => {
  const request = vi.fn().mockRejectedValue({ status: 429 });
  const read = pacedHistoryReads(request, async () => {});
  await expect(read({ method: "eth_getLogs" })).rejects.toEqual({
    status: 429,
  });
  expect(request).toHaveBeenCalledTimes(4);
  request.mockRejectedValueOnce(new Error("connection failed"));
  await expect(read({ method: "eth_call" })).rejects.toThrow(
    "connection failed",
  );
  expect(request).toHaveBeenCalledTimes(5);
  request.mockResolvedValueOnce("recovered");
  expect(await read({ method: "eth_chainId" })).toBe("recovered");
  expect(rateLimited(new Error("unrelated"))).toBe(false);
});
