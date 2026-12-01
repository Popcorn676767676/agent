import { serviceFailure } from "./service-diagnostics";

export class StaleMarketCheckpoint extends Error {
  constructor(
    public age: number,
    public limit: number,
  ) {
    super("Confirmed market checkpoint is stale; waiting for indexer");
  }
}

export type MarketStage =
  | "wallet permission"
  | "market data"
  | "strategy evaluation"
  | "fresh quote"
  | "wallet nonce"
  | "transaction simulation"
  | "gas estimation";

export function marketFailure(stage: MarketStage, error: unknown) {
  if (error instanceof StaleMarketCheckpoint)
    return `Market data unavailable: confirmed checkpoint age ${Math.ceil(error.age)}s exceeds the ${error.limit}s limit. Quote and transaction simulation were not attempted.`;
  // Never copy provider messages or revert payloads containing credentials.
  return `Automatic discovery: ${stage} failed [${serviceFailure(error)}]`;
}
