import type { Market } from "../shared/strategy";
import type { DB } from "./db";
// Persisted observations are only a cheap prefilter, never authority to submit.
export function observedMarket(snapshot: any): Market | null {
  try {
    if (!snapshot || !Array.isArray(snapshot.samples)) return null;
    return {
      ...snapshot,
      price: BigInt(snapshot.price),
      liquidity: BigInt(snapshot.liquidity),
      gasWei: BigInt(snapshot.gasWei),
      samples: snapshot.samples.map((s: any) => ({
        ...s,
        price: BigInt(s.price),
        volume: BigInt(s.volume),
      })),
    };
  } catch {
    return null;
  }
}

// A scan can outlive the snapshot it loaded while earlier candidates await
// quotes and gas estimates. Re-read the collector's latest observation before
// rejecting an expired cached one; this adds no RPC calls or trading authority.
export async function currentObservedMarket(
  db: DB,
  row: { token: string; snapshot: any },
  staleAfterSec: number,
  now = Math.floor(Date.now() / 1000),
): Promise<Market | null> {
  const cached = observedMarket(row.snapshot);
  if (!cached || now - cached.updatedAt <= staleAfterSec) return cached;
  const latest = (
    await db.query("SELECT snapshot FROM markets WHERE token=$1 AND supported=true", [row.token])
  ).rows[0];
  return observedMarket(latest?.snapshot) || cached;
}
