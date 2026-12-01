import { D1Conflict } from "./d1-db";
import { rateLimited, IndexRpcError } from "./history-rpc";

// Never serialize RPC errors: messages, URLs, bodies and stacks may contain keys
// or signed transactions. Only reviewed categories and numeric codes are kept.
export function serviceFailure(error: unknown): string {
  const details = new Set<string>();
  if (error instanceof D1Conflict) details.add("database-conflict");
  if (rateLimited(error)) details.add("rate-limit");
  let current = error as any;
  for (let depth = 0; current && depth < 8; depth++, current = current.cause) {
    if (current instanceof IndexRpcError) {
      details.add(`index-rpc-${current.endpoint}`);
      if (
        [
          "eth_getLogs",
          "eth_getBlockByNumber",
          "eth_blockNumber",
          "eth_chainId",
          "eth_call",
        ].includes(current.method)
      )
        details.add(current.method);
    }
    if (["TimeoutError", "AbortError"].includes(current.name))
      details.add(current.name);
    if (
      [
        "ECONNRESET",
        "ETIMEDOUT",
        "ECONNREFUSED",
        "EAI_AGAIN",
        "ENOTFOUND",
      ].includes(current.code)
    )
      details.add(current.code);
    if (
      Number.isInteger(current.status) &&
      current.status >= 400 &&
      current.status <= 599
    )
      details.add(`http-${current.status}`);
    if (
      Number.isInteger(current.code) &&
      current.code >= -32768 &&
      current.code <= -32000
    )
      details.add(`rpc-${current.code}`);
    if (current.message === "fetch failed") details.add("transport-failed");
    if (current.message === "Private D1 database unavailable")
      details.add("database-unavailable");
    if (current.message === "Indexer is unavailable or stale")
      details.add("indexer-stale");
  }
  return [...details].join(", ") || "unclassified-error";
}
