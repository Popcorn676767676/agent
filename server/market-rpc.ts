import { rateLimited } from "./history-rpc";

// Share this transport between both observation lanes. Pace request starts,
// not responses, so a slow market does not serialize all other market reads.
// The execution and signer clients do not use the observation queue.
export function pacedMarketReads(
  request: (args: { method: string; params?: any }) => Promise<any>,
  pause = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
) {
  const allowed = new Set([
    "eth_chainId",
    "eth_getBlockByNumber",
    "eth_getCode",
    "eth_call",
  ]);
  let queue: Promise<void> = Promise.resolve();
  let nextStart = 0;
  let coolingUntil = 0;
  return async (args: { method: string; params?: any }) => {
    if (!allowed.has(args.method))
      throw new Error("Market observation transport only permits reads");
    for (let attempt = 0; ; attempt++) {
      const slot = queue.then(async () => {
        while (Math.max(nextStart, coolingUntil) > now())
          await pause(Math.max(nextStart, coolingUntil) - now());
        nextStart = now() + 100;
      });
      queue = slot.catch(() => {});
      await slot;
      try {
        return await request(args);
      } catch (error) {
        if (!rateLimited(error)) throw error;
        coolingUntil = Math.max(coolingUntil, now() + 2000 * 2 ** attempt);
        if (attempt >= 3) throw error;
      }
    }
  };
}
