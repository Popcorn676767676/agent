import { serviceFailure } from "./service-diagnostics";
import { lifecycleVerified } from "../shared/verification-policy";
import { loadManifest, PonsAdapter, rpcClient, FACTORY, HOOK } from "./pons";
import type { DB } from "./db";
import { bundlerConfigured } from "./agent-bundler";
import { requireSelfFundedReview } from "./auto-wallet";
import { marketStore, currentWindowMode } from "./live-markets";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
export async function readiness(
  db?: DB,
  options: { checkWorker?: boolean } = {},
) {
  const blockers: string[] = [];
  const walletBlockers: string[] = [];
  const manifest = await loadManifest();
  if (process.env.LIVE_TRADING_ENABLED !== "true")
    blockers.push("Real-fund signing is disabled by default");
  if (!process.env.PONS_RPC_URL)
    walletBlockers.push("Execution RPC is not configured");
  // The Elysium live index uses its own persisted and verified coverage anchor.
  const rollingElysium = manifest?.chainId === ELYSIUM_CHAIN_ID && currentWindowMode();
  if (!rollingElysium && !process.env.PONS_START_BLOCK)
    blockers.push("Verified market deployment start block is not configured");
  if (
    process.env.LIVE_TRADING_ENABLED === "true" &&
    !process.env.DATABASE_URL &&
    db?.kind !== "d1" &&
    process.env.DB_BACKEND !== "d1"
  )
    blockers.push("Live execution requires durable D1 or PostgreSQL");
  if (!manifest)
    walletBlockers.push(
      "Reviewed wallet, executor and quoter deployment manifest is missing",
    );
  else {
    try {
      requireSelfFundedReview(manifest);
    } catch {
      walletBlockers.push(
        "Self-funded wallet review and verified EntryPoint are required",
      );
    }
    if (!manifest.reviewed || !manifest.sourceReviewId)
      walletBlockers.push("Documented wallet and execution review is required");
    if (!lifecycleVerified(manifest))
      walletBlockers.push(
        "Verified fork and an approved launch verification path are required",
      );
    if (manifest.chainId !== ELYSIUM_CHAIN_ID && (
      !manifest.contracts.factory ||
      manifest.contracts.factory.address.toLowerCase() !==
        FACTORY.toLowerCase() ||
      !manifest.contracts.hook ||
      manifest.contracts.hook.address.toLowerCase() !== HOOK.toLowerCase()
    ))
      walletBlockers.push("Manifest does not bind the supported PONS stack");
    for (const name of ["walletFactory", "v4Executor", "quoter", "poolManager"])
      if (!manifest.contracts[name])
        walletBlockers.push(`Missing verified ${name} deployment`);
    if (process.env.PONS_RPC_URL)
      try {
        await new PonsAdapter(rpcClient()).verify(manifest);
      } catch (error) {
        walletBlockers.push(
          `On-chain identity verification failed [${serviceFailure(error)}]`,
        );
      }
  }
  blockers.push(...walletBlockers);
  if (db && !bundlerConfigured())
    blockers.push("Self-funded transaction service is not configured");
  // API processes must not receive private signing credentials. They use fresh,
  // authenticated signer observations persisted by the execution service.
  if (!db && (!process.env.SIGNER_URL || !process.env.SIGNER_AUTH_TOKEN))
    blockers.push("Restricted signing service is not configured");
  if (db) {
    if (currentWindowMode()) {
      const current = (
        await marketStore(db).query(
          "SELECT b.timestamp FROM checkpoints c JOIN chain_blocks b ON b.number=c.block_number WHERE c.name='pons'",
        )
      ).rows[0];
      if (
        !current ||
        Date.now() / 1000 - Number(current.timestamp) > 60 ||
        Number(current.timestamp) > Date.now() / 1000 + 10
      )
        blockers.push("Current market coverage is not synchronized");
    }
    const h = (await db.query("SELECT * FROM heartbeats")).rows;
    const signer = h.find((r) => r.service === "signer");
    let signerReady = false;
    try {
      const identity = JSON.parse(signer?.message || "{}");
      signerReady = Boolean(
        signer?.ok &&
        Date.now() - new Date(signer.updated_at).getTime() < 60000 &&
        identity.chainId === manifest?.chainId &&
        identity.signingEnabled === true &&
        identity.selfFundedSigning === true &&
        manifest &&
        identity.operator?.toLowerCase() === manifest.operator.toLowerCase(),
      );
    } catch {
      /* Missing or keyless observations cannot authorize signing. */
    }
    if (!signerReady)
      blockers.push("Restricted signer is not verified and ready");
    for (const s of options.checkWorker === false
      ? ["indexer"]
      : ["indexer", "worker"]) {
      const row = h.find((r) => r.service === s);
      if (!row?.ok || Date.now() - new Date(row.updated_at).getTime() > 60000)
        blockers.push(
          `${s === "worker" ? "Execution worker" : "Indexer"} is not healthy`,
        );
    }
  }
  return {
    ready: blockers.length === 0,
    blockers,
    walletSetupReady: walletBlockers.length === 0,
    walletBlockers,
    protocolRisk: manifest?.chainId === ELYSIUM_CHAIN_ID
      ? "Wallet and Montra execution depend on the verified contracts in this deployment."
      : "PONS v2 audit reports remain unfinished in the current official disclosure. Our tests do not replace a protocol audit.",
    scope: manifest?.chainId === ELYSIUM_CHAIN_ID
      ? "Montra on Elysium · HYPE"
      : "PONS v2 · native ETH · Robinhood Chain 4663",
    manifest,
  };
}
