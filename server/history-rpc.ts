import { sharedReadBudget, createReadBudget } from "./rpc-budget";
import { createPublicClient, http, type Hex, type PublicClient } from "viem";
import { ELYSIUM_CHAIN_ID } from "../shared/network";

type ReadRequest = { method: string; params?: any };
type ReadTransport = (args: ReadRequest) => Promise<any>;

export class IndexRpcError extends Error {
  constructor(
    readonly endpoint: "history" | "state" | "fallback",
    readonly method: string,
    cause: unknown,
  ) {
    super("Indexer RPC read failed", { cause });
  }
}

function identifiedRead(
  request: ReadTransport,
  endpoint: IndexRpcError["endpoint"],
): ReadTransport {
  return async (args) => {
    try {
      return await request(args);
    } catch (error) {
      throw new IndexRpcError(endpoint, args.method, error);
    }
  };
}

// Only explicit numeric, bounded log ranges can use another endpoint. Never
// return a partial range or submit transactions through this read-only path.
export function fallbackLogReads(
  primary: ReadTransport,
  secondary: ReadTransport,
): ReadTransport {
  let blockedUntil = 0;
  return async (args) => {
    if (args.method !== "eth_getLogs")
      throw new Error("Log fallback only permits eth_getLogs");
    const filter = args.params?.[0];
    if (
      !/^0x[0-9a-f]+$/i.test(filter?.fromBlock || "") ||
      !/^0x[0-9a-f]+$/i.test(filter?.toBlock || "")
    )
      throw new Error("Log fallback requires explicit block bounds");
    const from = BigInt(filter.fromBlock),
      to = BigInt(filter.toBlock);
    if (to < from || to - from >= 10000n || filter.blockHash)
      throw new Error("Invalid fallback log range");
    if (Date.now() >= blockedUntil) {
      try {
        return await primary(args);
      } catch (error) {
        if (!rateLimited(error)) throw error;
        blockedUntil = Date.now() + Math.max(30000, retryAfterMs(error));
      }
    }
    const ranges: bigint[] = [];
    for (let start = from; start <= to; start += 10n) ranges.push(start);
    const results: any[][] = new Array(ranges.length);
    // Shared admission still limits requests/second. Overlap network latency,
    // rather than adding a round trip and a second throttle for every ten blocks.
    let cursor = 0;
    const lanes = await Promise.allSettled(
      Array.from({ length: Math.min(4, ranges.length) }, async () => {
        try {
          while (cursor < ranges.length) {
            const index = cursor++,
              start = ranges[index];
            const end = start + 9n < to ? start + 9n : to;
            const result = await secondary({
              method: "eth_getLogs",
              params: [
                {
                  ...filter,
                  fromBlock: `0x${start.toString(16)}`,
                  toBlock: `0x${end.toString(16)}`,
                },
              ],
            });
            if (!Array.isArray(result))
              throw new Error("Invalid fallback log response");
            results[index] = result;
          }
        } catch (error) {
          cursor = ranges.length;
          throw error;
        }
      }),
    );
    const failed = lanes.find((lane) => lane.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    return results.flat();
  };
}

export function fallbackContractReads(
  primary: ReadTransport,
  secondary: ReadTransport,
): ReadTransport {
  let blockedUntil = 0;
  return async (args) => {
    if (args.method !== "eth_call")
      throw new Error("Contract fallback only permits eth_call");
    if (Date.now() >= blockedUntil) {
      try {
        return await primary(args);
      } catch (error) {
        if (!rateLimited(error)) throw error;
        blockedUntil = Date.now() + Math.max(30000, retryAfterMs(error));
      }
    }
    return secondary(args);
  };
}

export function rateLimited(error: unknown): boolean {
  let current = error as any;
  for (let depth = 0; current && depth < 8; depth++, current = current.cause)
    if (
      current.status === 429 ||
      current.code === 429 ||
      (current.code === -32005 &&
        /\bthis RPC is busy; try again\b/i.test(String(current.details || current.message || ""))) ||
      /too many requests|rate[ _-]limit/i.test(
        String(
          current.details || current.shortMessage || current.message || "",
        ),
      )
    )
      return true;
  return false;
}

export function retryAfterMs(error: unknown, now = Date.now()): number {
  let current = error as any;
  for (let depth = 0; current && depth < 8; depth++, current = current.cause) {
    const headers = current.headers;
    const raw =
      headers?.get?.("retry-after") ??
      headers?.["retry-after"] ??
      headers?.["Retry-After"];
    if (raw == null) continue;
    const seconds = Number(raw);
    const delay = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(String(raw)) - now;
    if (Number.isFinite(delay) && delay > 0) return delay;
  }
  return 0;
}

// Only historical reads use this queue. Never retry or submit signed transactions.
export function pacedHistoryReads(
  request: (args: { method: string; params?: any }) => Promise<any>,
  pause = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
  spacingMs = 250,
) {
  let queue: Promise<unknown> = Promise.resolve();
  let spacing = spacingMs;
  let successes = 0;
  let cooldownUntil = 0;
  const allowed = new Set([
    "eth_chainId",
    "eth_blockNumber",
    "eth_getBlockByNumber",
    "eth_getLogs",
    "eth_call",
  ]);
  return (args: { method: string; params?: any }) => {
    if (!allowed.has(args.method))
      return Promise.reject(
        new Error("History transport only permits indexer reads"),
      );
    const result = queue.then(async () => {
      await pause(Math.max(spacing, cooldownUntil - Date.now()));
      for (let attempt = 0; ; attempt++) {
        try {
          const value = await request(args);
          if (++successes >= 8) {
            spacing = Math.max(spacingMs, Math.ceil(spacing * 0.8));
            successes = 0;
          }
          return value;
        } catch (error) {
          if (!rateLimited(error)) throw error;
          successes = 0;
          spacing = Math.min(4000, Math.max(spacingMs, spacing * 2));
          const delay = Math.max(2000 * 2 ** attempt, retryAfterMs(error));
          cooldownUntil = Date.now() + delay;
          if (attempt >= 3) throw error;
          await pause(delay);
          cooldownUntil = 0;
        }
      }
    });
    queue = result.catch(() => {});
    return result;
  };
}

export function historyRpcClient(url: string, live = false, stateUrl = url, archiveUrl = stateUrl) {
  return createPublicClient({
    transport: (options) => {
      const history = identifiedRead(
        sharedReadBudget(
          url,
          http(url, { timeout: 20000, retryCount: 0 })(options).request,
        ),
        "history",
      );
      const fallback = identifiedRead(
        sharedReadBudget(
          stateUrl,
          http(stateUrl, { timeout: 20000, retryCount: 0 })(options).request,
          1,
        ),
        "fallback",
      );
      const liveLogs =
        url === stateUrl
          ? history
          : fallbackLogReads(
              createReadBudget(undefined, undefined, 500)(history),
              fallback,
            );
      const contractPrimary = identifiedRead(
        sharedReadBudget(
          archiveUrl,
          http(archiveUrl, { timeout: 20000, retryCount: 0 })(options).request,
        ),
        "state",
      );
      const contracts = pacedHistoryReads(
        archiveUrl !== stateUrl || url === stateUrl
          ? contractPrimary
          : fallbackContractReads(contractPrimary, history),
        undefined,
        archiveUrl !== stateUrl ? 2000 : 500,
      );
      const base = http(live ? stateUrl : url, {
        timeout: 20000,
        retryCount: 0,
        retryDelay: 1000,
        // Admission is paced across all clients. Keep only a short coalescing
        // window so serial anchor checks do not each add half a second.
        // Public dRPC accepts at most three RPC items in one HTTP batch.
        batch: live ? { batchSize: 3, wait: 25 } : false,
      })(options);
      const state = identifiedRead(
        http(stateUrl, {
          timeout: 20000,
          retryCount: 0,
          retryDelay: 1000,
        })(options).request,
        "state",
      );
      return {
        ...base,
        request: (live
          ? liveHistoryReads(
              identifiedRead(
                sharedReadBudget(stateUrl, base.request, 1),
                "state",
              ),
              (args) =>
                args.method === "eth_call"
                  ? contracts(args)
                  : sharedReadBudget(stateUrl, state, 1)(args),
              liveLogs,
            )
          : pacedHistoryReads(
              identifiedRead(base.request, "history"),
            )) as typeof base.request,
      };
    },
  });
}

export function liveHistoryReads(
  request: (args: { method: string; params?: any }) => Promise<any>,
  single = request,
  logs = single,
) {
  const allowed = new Set([
    "eth_chainId",
    "eth_blockNumber",
    "eth_getBlockByNumber",
    "eth_getLogs",
    "eth_call",
  ]);
  return (args: { method: string; params?: any }) => {
    if (!allowed.has(args.method))
      return Promise.reject(
        new Error("History transport only permits indexer reads"),
      );
    if (args.method === "eth_getLogs") return logs(args);
    if (args.method !== "eth_getBlockByNumber") return single(args);
    // Some RPC gateways omit responses when a header batch is too large.
    // Retry only these idempotent reads individually; never accept partial data.
    return request(args).catch((error) => {
      // A 429 affects the endpoint, not just batching. Do not amplify it with
      // ten immediate individual retries against the same provider.
      if (rateLimited(error)) throw error;
      return single(args);
    });
  };
}

// The Montra endpoint accepts batched headers. Coalesce the indexer's pinned
// header reads so a dense range stays within the Worker's subrequest budget.
export function montraIndexRpc(url: string, budget: ReturnType<typeof createReadBudget>) {
  return createPublicClient({
    transport: (options) => {
      const settings = { timeout: 15000, retryCount: 0 };
      const single = http(url, settings)(options);
      let nextHeaderBatch = 0;
      const headers = http(url, {
        ...settings,
        // Montra accepts at most 50 calls per HTTP batch. Keep some headroom.
        batch: { batchSize: 40, wait: 10 },
        fetchFn: async (request, init) => {
          const now = Date.now();
          const slot = Math.max(now, nextHeaderBatch);
          nextHeaderBatch = slot + 850;
          if (slot > now) await new Promise((resolve) => setTimeout(resolve, slot - now));
          return fetch(request, init);
        },
      })(options);
      const read = liveHistoryReads(headers.request, budget(single.request));
      return {
        ...single,
        request: identifiedRead(async (args) => {
          try {
            return await read(args);
          } catch (error) {
            if (!rateLimited(error)) throw error;
            const cooldown = Math.max(1500, retryAfterMs(error));
            // Longer throttles return control to the Durable Object alarm.
            if (cooldown > 12000) throw error;
            await new Promise((resolve) => setTimeout(resolve, cooldown));
            return read(args);
          }
        }, "history") as typeof single.request,
      };
    },
  });
}

export function withVerifiedElysiumLogs(primary: PublicClient, source: PublicClient): PublicClient {
  const checked = new Map<string, Promise<Hex | null>>();
  return {
    ...primary,
    getLogs: (async (args: Parameters<PublicClient["getLogs"]>[0]) => {
      const from = args?.fromBlock;
      const to = args?.toBlock;
      if (typeof from !== "bigint" || typeof to !== "bigint" ||
          from < 0n || to < from || to - from >= 10000n || args?.blockHash)
        throw new Error("Elysium logs require a bounded confirmed range");
      const range = `${from}:${to}`;
      let verified = checked.get(range);
      if (!verified) {
        verified = (async () => {
          if (await source.getChainId() !== ELYSIUM_CHAIN_ID) return null;
          let hash: Hex | null = null;
          for (const blockNumber of new Set([from, to])) {
            const [canonical, secondary] = await Promise.all([
              primary.getBlock({ blockNumber }),
              source.getBlock({ blockNumber }),
            ]);
            if (!canonical.hash || canonical.hash !== secondary.hash) return null;
            hash = canonical.hash;
          }
          return hash;
        })();
        checked.set(range, verified);
      }
      const endHash = await verified;
      if (!endHash) throw new Error("Elysium log source does not match the indexed chain");
      for (let attempt = 0; ; attempt++) {
        try {
          const logs = await source.getLogs(args);
          if ((await source.getBlock({ blockNumber: to })).hash !== endHash)
            throw new Error("Elysium log source changed during the confirmed read");
          return logs;
        } catch (error) {
          if (!rateLimited(error) || attempt >= 1) throw error;
          const delay = Math.max(4000, retryAfterMs(error));
          if (delay > 12000) throw error;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }) as PublicClient["getLogs"],
  };
}
