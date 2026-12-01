import { it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  bundlerFees,
  bundlerRpc,
  bundlerConfigured,
  createBundlerAdmission,
} from "../server/agent-bundler";
const request = vi.fn();
it("recognizes exact already-known acknowledgement", async () => {
  request.mockResolvedValue(
    Response.json({ error: { code: -32602, message: "already known" } }),
  );
  const error = await bundlerRpc("eth_sendUserOperation", []).catch((e) => e);
  expect(error.alreadyKnown).toBe(true);
});
it("preserves only the contract revert selector from provider data", async () => {
  request.mockResolvedValue(
    Response.json({
      error: {
        code: -32500,
        message: "AA23 reverted",
        data: { revertData: "0xe3372e2d", reason: "private-key" },
      },
    }),
  );
  const error = await bundlerRpc("eth_estimateUserOperationGas", []).catch(
    (e) => e,
  );
  expect(error.message).toContain("revert selector 0xe3372e2d");
  expect(error.message).not.toContain("private-key");
});
beforeEach(() => {
  vi.stubEnv("AGENT_BUNDLER_URL", "https://bundler.invalid/v2/private-key");
  vi.stubEnv("AGENT_BUNDLER_PROVIDER", "rundler");
  vi.stubGlobal("fetch", request);
  request.mockReset();
});
it("uses Pimlico fast fees only when explicitly configured", async () => {
  vi.stubEnv("AGENT_BUNDLER_PROVIDER", "pimlico");
  request.mockResolvedValue(
    Response.json({
      result: {
        fast: { maxFeePerGas: "0x100", maxPriorityFeePerGas: "0x10" },
        suggested: { maxFeePerGas: "0x200", maxPriorityFeePerGas: "0x20" },
      },
    }),
  );
  expect(await bundlerFees()).toEqual({
    maxFeePerGas: 256n,
    maxPriorityFeePerGas: 16n,
  });
  expect(JSON.parse(request.mock.calls[0][1].body).method).toBe(
    "pimlico_getUserOperationGasPrice",
  );
});
it("rejects a wrong provider response and unknown configuration without fallback", async () => {
  vi.stubEnv("AGENT_BUNDLER_PROVIDER", "pimlico");
  request.mockResolvedValue(
    Response.json({
      result: {
        suggested: { maxFeePerGas: "0x100", maxPriorityFeePerGas: "0x10" },
      },
    }),
  );
  await expect(bundlerFees()).rejects.toThrow("Invalid bundler fee estimate");
  expect(request).toHaveBeenCalledTimes(1);
  vi.stubEnv("AGENT_BUNDLER_PROVIDER", "unknown");
  expect(bundlerConfigured()).toBe(false);
  await expect(bundlerRpc("eth_sendUserOperation", [])).rejects.toThrow(
    "not configured",
  );
  expect(request).toHaveBeenCalledTimes(1);
});
it("spaces simultaneous bundler requests below the public 20/minute limit", async () => {
  vi.useFakeTimers();
  try {
    const started = Date.now();
    const times: number[] = [];
    const admit = createBundlerAdmission(3500);
    const pending = Promise.all(
      Array.from({ length: 22 }, async () => {
        await admit();
        times.push(Date.now() - started);
      }),
    );
    await vi.runAllTimersAsync();
    await pending;
    expect(times).toHaveLength(22);
    expect(times[0]).toBe(0);
    for (let i = 1; i < times.length; i++)
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(3500);
    expect(times.filter((t) => t < 60000).length).toBeLessThanOrEqual(20);
  } finally {
    vi.useRealTimers();
  }
});
it("never retries a submitted operation on a public bundler error", async () => {
  vi.stubEnv("AGENT_BUNDLER_URL", "https://public.pimlico.io/v2/4663/rpc");
  vi.stubEnv("AGENT_BUNDLER_PROVIDER", "pimlico");
  request.mockResolvedValue(
    Response.json(
      { error: { code: 429, message: "Too many requests" } },
      { status: 429 },
    ),
  );
  await expect(bundlerRpc("eth_sendUserOperation", [])).rejects.toMatchObject({
    status: 429,
  });
  expect(request).toHaveBeenCalledTimes(1);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("uses the bundler's buffered inclusion fees including its nonzero priority requirement", async () => {
  request.mockResolvedValue(
    Response.json({
      result: {
        suggested: {
          maxFeePerGas: "0x26777eb",
          maxPriorityFeePerGas: "0x199005",
        },
      },
    }),
  );
  expect(await bundlerFees()).toEqual({
    maxFeePerGas: 0x26777ebn,
    maxPriorityFeePerGas: 0x199005n,
  });
  expect(JSON.parse(request.mock.calls[0][1].body).method).toBe(
    "rundler_getUserOperationGasPrice",
  );
});
it.each([
  undefined,
  {},
  { maxFeePerGas: "0x10", maxPriorityFeePerGas: "0x0" },
  { maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x2" },
  { maxFeePerGas: "invalid", maxPriorityFeePerGas: "0x1" },
  { maxFeePerGas: `0x1${"00".repeat(16)}`, maxPriorityFeePerGas: "0x1" },
])(
  "rejects malformed or unsafe fees without falling back to ordinary zero-tip estimates: %j",
  async (suggested) => {
    request.mockResolvedValue(Response.json({ result: { suggested } }));
    await expect(bundlerFees()).rejects.toThrow("Invalid bundler fee estimate");
    expect(request).toHaveBeenCalledTimes(1);
  },
);
it("preserves safe rejection category and RPC code but never includes a provider URL, key or operation payload", async () => {
  request.mockResolvedValue(
    Response.json({
      error: {
        code: -32500,
        message: `maxPriorityFeePerGas too low https://bundler.invalid/v2/private-key signature=0x${"aa".repeat(65)}`,
      },
    }),
  );
  const error = await bundlerRpc("eth_sendUserOperation", []).catch((e) => e);
  expect(error.message).toContain("fee is below the bundler requirement");
  expect(error.code).toBe(-32500);
  expect(JSON.stringify(error)).not.toMatch(
    /private-key|https:|signature|aaaa/,
  );
});
it("does not fall back or hide rate limits when fee lookup fails", async () => {
  request.mockResolvedValue(
    Response.json(
      { error: { code: -32005, message: "Too many requests" } },
      { status: 429 },
    ),
  );
  await expect(bundlerFees()).rejects.toMatchObject({
    status: 429,
    code: -32005,
  });
  expect(request).toHaveBeenCalledTimes(1);
});
it("reports a permanent validation-rule rejection distinctly from RPC throttling", async () => {
  request.mockResolvedValue(
    Response.json({
      error: { code: -32502, message: "provider secret details" },
    }),
  );
  await expect(bundlerRpc("eth_sendUserOperation", [])).rejects.toThrow(
    "account validation violates bundler rules",
  );
});
it("preserves HTTP throttling even when the provider returns HTML instead of JSON", async () => {
  request.mockResolvedValue(
    new Response("<html>Rate limited</html>", { status: 429 }),
  );
  await expect(bundlerFees()).rejects.toMatchObject({ status: 429 });
});
