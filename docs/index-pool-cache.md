# Persistent index pool identities

Previously every process restart reconstructed all pool IDs via getLaunchedToken.
At two calls per second, over a thousand markets delayed fresh coverage for minutes.
The indexer now reads pool_id from markets/live_markets and queries only missing
identities. RPC reads use the batch's confirmed block, validate token/curve/native
quote, and persist identities atomically with the canonical checkpoint. Reorg
rollback deletes/rebuilds markets and therefore invalidates these identities.
Uncommitted identities are no longer reused across failed batches.

Publication requires explicit user approval for:
1. Apply D1 migration 0004_index_pool_cache.sql.
2. Verify the seed checkpoint against the live chain and retained live_chain_blocks,
   then apply artifacts/pool-cache-seed.sql (prepared from verified public RPC reads).
   It only fills null IDs for matching token/curve rows with the retained anchor.
3. Deploy the new engine image and updated engine revision; preserve web/signer.
4. Verify fresh checkpoints after startup and subsequent sustained readiness.

The seed avoids the one-time warm-up of existing markets during the first upgrade.
New markets appearing after the seed still receive on-chain checks. Never move or
skip the indexing checkpoint to shorten catch-up. A reorg may require rebuilding.

Local validation: D1 restart test uses a new client whose readContract always fails;
indexing resumes using the persisted pool ID without calling it. Rollback clears
cached identities. 29 targeted tests and full build passed. No production writes
or deployment have been performed for this change.
