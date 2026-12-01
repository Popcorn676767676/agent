# Engine release isolation

The gateway hashes each container's environment and restarts it when the hash
changes. Previously, a frontend-only release changed DEPLOYMENT_REVISION for
both containers. This restarted the indexer even with an unchanged engine image.
During catch-up, freshness checks correctly suspended trading.

ENGINE_DEPLOYMENT_REVISION now overrides DEPLOYMENT_REVISION only inside the
engine. Frontend-only releases must preserve this value and the engine image.
Engine releases must update it along with the immutable engine image. The full
release generator sets both revisions because it updates both images.

For the first migration, pin ENGINE_DEPLOYMENT_REVISION to the currently running
DEPLOYMENT_REVISION. This keeps the effective engine environment hash unchanged.
The prepared artifacts/wrangler.indexer-isolation.json does this for the current
release and retains both deployed images. It has not been deployed.

RPC, secrets, execution mode and other engine configuration remain included in
the environment hash. Freshness checks and recovery gates are unchanged. This
fix prevents unnecessary engine restarts during UI releases; actual RPC outages
and engine upgrades can still require recovery.

Validated with 21 hosting/release/recovery tests, TypeScript checks and a
Cloudflare Worker dry-run. Live read-only checks showed synchronized indexing
and a healthy scheduler; the user's agent was paused, so it was not resumed.
