import { AsyncLocalStorage } from "node:async_hooks";
import { rateLimited, retryAfterMs } from "./history-rpc";
type Request = { method: string; params?: any };
type Send = (args: Request) => Promise<any>;
const reads = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_call",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_getLogs",
]);
// One admission queue per endpoint per process, shared by worker, collectors and indexer.
// Only idempotent reads are retried; signed submissions never enter this queue.
export function createReadBudget(
  pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  now = Date.now,
  minimumSpacing = 125,
) {
  let next = 0,
    cooldown = 0,
    spacing = minimumSpacing,
    successes = 0;
  const pending = new Map<string, Promise<any>>();
  const slots: { priority: number; resolve: () => void }[] = [];
  let draining = false,
    urgentRun = 0;
  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (slots.length) {
        while (Math.max(next, cooldown) > now())
          await pause(Math.max(next, cooldown) - now());
        slots.sort((a, b) => b.priority - a.priority);
        // Reserve timely index progress, while allowing collectors to advance.
        const index =
          urgentRun >= 8
            ? slots.findIndex(
                (slot) => slot.priority === slots.at(-1)!.priority,
              )
            : 0;
        const slot = slots.splice(index, 1)[0];
        urgentRun = slot.priority > 0 ? urgentRun + 1 : 0;
        next = now() + spacing;
        slot.resolve();
        await Promise.resolve();
      }
    } finally {
      draining = false;
    }
  }
  return (send: Send, priority = 0): Send =>
    (args) => {
      if (!reads.has(args.method)) return send(args);
      const key = JSON.stringify(args);
      const existing = pending.get(key);
      if (existing) return existing;
      const result = (async () => {
        for (let attempt = 0; ; attempt++) {
          await new Promise<void>((resolve) => {
            slots.push({ priority, resolve });
            void drain();
          });
          try {
            const value = await send(args);
            if (++successes >= 64) {
              spacing = Math.max(minimumSpacing, Math.floor(spacing * 0.9));
              successes = 0;
            }
            return value;
          } catch (error) {
            if (!rateLimited(error)) throw error;
            successes = 0;
            spacing = Math.min(Math.max(1000, minimumSpacing), spacing * 2);
            cooldown = Math.max(
              cooldown,
              now() + Math.max(retryAfterMs(error), 2000 * 2 ** attempt),
            );
            if (args.method === "eth_getLogs" || attempt >= 2) throw error;
          }
        }
      })();
      pending.set(key, result);
      void result
        .finally(() => {
          if (pending.get(key) === result) pending.delete(key);
        })
        .catch(() => {});
      return result;
    };
}
const budgets = new Map<string, ReturnType<typeof createReadBudget>>();
const workerBudgets = new AsyncLocalStorage<typeof budgets>();

export function withRpcReadBudget<T>(run: () => Promise<T>) {
  return workerBudgets.run(new Map(), run);
}
export function rpcReadSpacing() {
  const raw = process.env.PONS_RPC_MIN_SPACING_MS || "125";
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < 50 ||
    value > 5000
  )
    throw new Error(
      "PONS_RPC_MIN_SPACING_MS must be an integer from 50 to 5000",
    );
  return value;
}
export function sharedReadBudget(
  endpoint: string,
  send: Send,
  priority = 0,
): Send {
  const spacing = rpcReadSpacing();
  const key = JSON.stringify([endpoint, spacing]);
  const scope = workerBudgets.getStore() ?? budgets;
  let budget = scope.get(key);
  if (!budget) {
    budget = createReadBudget(undefined, undefined, spacing);
    scope.set(key, budget);
  }
  return budget(send, priority);
}
