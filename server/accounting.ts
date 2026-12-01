import type { Agent } from "../shared/config";
import { type Address } from "viem";
import { PonsAdapter, rpcClient, loadManifest, quoteSell } from "./pons";
import { v4Quote } from "./market-reader";
export async function unrealizedQuote(agent: Agent, positions: any[]) {
  if (!positions.length) return { value: "0", at: null, error: null };
  try {
    const manifest = await loadManifest();
    if (!manifest || !agent.wallet)
      throw new Error("No verified wallet or routing manifest");
    const adapter = new PonsAdapter(rpcClient());
    await adapter.verify(manifest);
    const block = await adapter.client.getBlock();
    if (
      Date.now() / 1000 - Number(block.timestamp) >
      agent.config.staleAfterSec
    )
      throw new Error("RPC block is stale");
    let value = 0n;
    for (const p of positions) {
      const state = await adapter.state(
        p.token,
        agent.wallet as Address,
        block.number,
      );
      const q = state.curve
        ? quoteSell(state.curve, BigInt(p.quantity))
        : state.phase === "pool"
          ? await v4Quote(adapter.client, p.token, false, BigInt(p.quantity))
          : null;
      if (!q) throw new Error("Position is not currently sellable");
      value += q.output - BigInt(p.cost_wei);
    }
    return {
      value: value.toString(),
      at: new Date(Number(block.timestamp) * 1000).toISOString(),
      error: null,
    };
  } catch {
    return {
      value: null,
      at: null,
      error:
        "Fresh executable exit valuation unavailable. No price is assumed.",
    };
  }
}
