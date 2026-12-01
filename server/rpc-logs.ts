import type { Address, Log, PublicClient, AbiEvent } from "viem";

export function logRangeLimit(value?: string): bigint {
  const raw = value || "100";
  if (!/^[1-9][0-9]{0,4}$/.test(raw) || BigInt(raw) > 10000n)
    throw new Error("PONS_LOG_BLOCK_RANGE must be an integer from 1 to 10000");
  return BigInt(raw);
}

// Split only transport requests; the indexer still commits one complete batch.
// Any subrequest failure rejects the whole batch before its checkpoint advances.
export async function logsInRanges(
  client: Pick<PublicClient, "getLogs">,
  query: {
    address: Address | Address[];
    fromBlock: bigint;
    toBlock: bigint;
    event?: AbiEvent;
    args?: Record<string, unknown>;
  },
  limit: bigint,
): Promise<Log[]> {
  if (limit < 1n || limit > 10000n)
    throw new Error("Invalid RPC log block limit");
  const logs: Log[] = [];
  async function readRange(fromBlock: bigint, toBlock: bigint): Promise<Log[]> {
    try {
      const base = { address: query.address, fromBlock, toBlock };
      return await client.getLogs(
        (query.event
          ? { ...base, event: query.event, args: query.args }
          : base) as any,
      );
    } catch (error: any) {
      const details = String(
        error?.details || error?.cause?.details || error?.cause?.message || "",
      );
      if (
        fromBlock < toBlock &&
        /logs matched by query exceeds limit|too many (?:results|logs)|block range.*(?:limit|exceed)/i.test(
          details,
        )
      ) {
        const middle = (fromBlock + toBlock) / 2n;
        return [
          ...(await readRange(fromBlock, middle)),
          ...(await readRange(middle + 1n, toBlock)),
        ];
      }
      throw error;
    }
  }
  for (let from = query.fromBlock; from <= query.toBlock; from += limit) {
    const to =
      from + limit - 1n < query.toBlock ? from + limit - 1n : query.toBlock;
    logs.push(...(await readRange(from, to)));
  }
  return logs;
}
