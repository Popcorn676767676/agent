# Execution integration — 19 October 2026

Update: the owner subsequently selected preparation for direct mainnet without mandatory public testnet. See [current launch instructions](mainnet-launch.md). The testnet prerequisite below describes the earlier state and is superseded; no testnet success is claimed.

The owner has lifted the previous infrastructure spending restriction. This authorizes deployment work, not wallet signatures, deposits or live trade permissions. Telegram remains postponed.

## Implemented and verified

- The private `loopi-signer` Worker and container application were created in the owner's Cloudflare account. There is no public route. Existing D1, RPC and service-authentication secrets were provisioned with the owner's explicit approval. The engine's service binding passed an actual cloud preflight: unauthenticated health denied, authenticated health accepted, missing operator reported truthfully, and signing rejected in standby. Application ID: `a034d88b-50b2-4eca-9b5d-1d17512e1f2b`.
- Cloud containers have explicit `EXECUTION_MODE=standby|live`. Standby is the default. Live configuration requires verified deployment identities and actual review/fork/public-testnet evidence. These deployment assertions are not evidence by themselves and must not be set merely to make a UI green. A mode, manifest or credential change changes a digest of the container environment and restarts the old process. Plaintext credentials are not stored in Durable Object storage.
- The isolated signer supports Cloudflare encrypted secret injection and mounted secrets elsewhere. It removes the environment key entry before starting its server, checks the derived public address against the verified manifest, and verifies chain/code identities. API and execution containers never receive the private key. On-chain owner policies still determine permitted markets, budgets, recipients and expiry.
- RPC simulation occurs before the short D1 signing transaction. Agent ownership, active status, configuration and durable intent are rechecked immediately before signing. No signed bytes are returned until persisted; an ambiguous commit is never automatically retried. This avoids long-lived snapshots conflicting with indexer writes. A regression test covers a pause during RPC verification.
- Indexing retains confirmed range anchors and every event-bearing block instead of reading/storing every empty block. Market discovery and its checkpoint commit together. Concurrent indexers cannot overwrite a newer checkpoint. Large D1 batches shrink before submission; an oversized single block still fails closed. Sparse-anchor reorganization recovery searches stored predecessors. A behind-head indexer reports catching up rather than healthy. Catch-up does not sleep five seconds between successful batches.
- `PONS_INDEX_RPC_URL` allows a separately verified read-only history provider, while transaction simulation/submission keeps using `PONS_RPC_URL`. `PONS_INDEX_BATCH_BLOCKS` and `PONS_LOG_BLOCK_RANGE` accept bounded ranges up to 10,000 blocks. Full historical coverage still needs to finish; these changes do not fabricate a current checkpoint.
- The Docker build now fails if OS security-index refresh fails, rather than silently building after an unsuccessful update.

## Tests

Full regression: **132 passed, 1 optional fork test skipped**. Actual D1 regression: **48 passed**, including local EVM create/configure/fund/buy/reconcile/pause/withdraw with test assets, and an exact cryptographically signed test transaction persisted and recovered without signing twice. Type checks and application build passed. Production dependency installation reported zero npm vulnerabilities; this is not an OS vulnerability audit or independent review.

An actual archive read exposed an upstream limit: querying every event on the shared Uniswap PoolManager returned more than 10,000 logs. The indexer now requests only Swap events for verified native PONS pool IDs. It clears that cache on reorganization, and splits explicitly rejected oversized read ranges without retrying unrelated network failures. The subsequent focused D1/RPC regression passed **12 tests**. A real, read-only archive range from 26841846 through 26851845 committed successfully on an isolated local D1.

Cloud deployment uses immutable runtime `sha256:387e9d2b9e7fcdf723c79eb924e4d6d38825d4656805d6e6ad95e4a2560901b7` (`execution-v5`). A release revision is included in each container environment so updating an image also restarts a still-running older process. Background execution is enabled, but `EXECUTION_MODE=standby` and no operator secret is uploaded. The separate official public RPC is used only for historical indexing with bounded 10,000-block requests; the configured execution RPC remains unchanged.

The deployed API checks passed at 21:27:06 UTC on execution-v3 and desktop/iPhone browser checks at 21:17:25 UTC on an earlier image. The first API save probe during deployment/backup failed; the complete repeat passed. A private D1 SQL export restored into an isolated SQLite database with `integrity_check=ok`, zero foreign-key violations, 13 agents and 20 configuration versions. This restore test did not overwrite the cloud database. Exports and restored data remain ignored local files.

Trivy scanned the `execution-v2` image: 0 Node package findings; Debian had 1 critical, 56 high, 87 medium, 83 low and 1 unknown finding, with no reported available fixed versions. `execution-v5` retains those dependency/OS layers, but that scan is not a scan of the newer digest. Applicability review remains open. Do not describe this as an audited or production-safe release.

The earlier successful real-PONS Cancun fork evidence remains in `fork-cancun-result.json`. No Solidity source changed in this release. Local/fork tests are not public-testnet evidence or mainnet transactions.

## Owner deployment preparation

`npx tsx scripts/prepare-owner-launch.ts` performs read-only chain/code checks and estimates three unsigned deployments for owner `0x669513beb2276E671780c6A6f75E3859915f0CaA`: executor, quoter, wallet factory. It uses the observed pending nonce to derive addresses and validates that no owner transaction is pending. It never signs or sends transactions. Re-run after any nonce/fee change and verify each deployment receipt before proceeding to the next.

The private prepared bundle is `artifacts/owner-launch.json`. Its signing-ready flag is **false**. At the observed fee level, the three buffered gas estimates totalled **0.0001528617224 ETH**; the owner address could not cover that estimate. This is an observation, not a deposit instruction or a guaranteed future fee. Agent capital and operator gas are separate.

A dedicated unfunded operator identity was generated locally: `0xC4f60FcE1a6DC693f7cf7fBb0193831B756303D1`. Its private key remains in an ignored file restricted to the current Windows user; it has not been uploaded, funded or enabled. Do not confuse it with the owner address or send funds before release verification.

## External and financial boundaries still outstanding

1. Complete review of the final contract/signer/operational release. Existing independent-review requirements have not been satisfied by these self-tests.
2. Obtain a compatible PONS public-testnet deployment and run the lifecycle there. Official documentation checked again on 18 October UTC says test-network early access is requested from `contact@ponsfamily.com`; no such access or evidence was supplied. No message has been sent. PONS also still states its v2 audits have not closed: https://docs.ponsfamily.com/v2#audits.
3. Finish historical ingestion and verify deployed recovery/freshness. A busy block beyond the atomic D1 limit remains a disclosed fail-closed limitation, not supported unlimited throughput.
4. After verification, the owner must approve exact deployment transactions in their wallet. Verify actual runtime bytecode and immutable parameters before constructing the final deployment manifest. Predicted addresses are not deployed contracts.
5. Provision the dedicated operator secret only to the isolated signer, configure the evidenced live release, verify its identity, then let the owner create a restricted agent wallet and approve markets, limits, expiry, funding and explicit activation. No coding request supplies these wallet signatures.

## Draft request for PONS test-network access — not sent

Subject: PONS v2 public-testnet integration access for LOOPI

We are integrating an owner-controlled trading agent with PONS v2 on Robinhood Chain. Our local Cancun fork checks cover curve buy/sell, graduation, v4 buy/sell, quoter output, fees, pause and owner withdrawals. Before requesting mainnet deployment signatures, we need a compatible public-testnet round trip with test assets. Please provide the supported testnet chain ID/RPC, deployed v2 factory/hook/pool-manager addresses, verified source/ABI references, faucet/test-asset instructions and any launcher allowlisting requirements. We are not requesting custody or unrestricted trading keys.

No secrets, private user data or funding instructions belong in this request.

## Historical provider follow-up

The live archive replay subsequently returned explicit RPC 429 rate limits. The separate history client now serializes only an allowlist of read methods, spaces requests 250 ms apart, and retries explicit rate-limit failures at most three times with bounded backoff. Unknown transport failures and all non-allowlisted methods are not retried. The loop also backs off after consecutive failures. Dense ranges shrink before fetching all block headers when they cannot fit the atomic D1 statement limit. Six RPC/queue tests, twelve D1/RPC tests, fifteen hosting/release tests and final type checks passed after these changes. A seeded isolated D1 replay at the live checkpoint successfully advanced from block 27836063 to 27836163 with the real archive provider. Full historical catch-up and sustained deployed health remain separate acceptance checks.


## Final rollout observations

Final immutable runtime: `sha256:387e9d2b9e7fcdf723c79eb924e4d6d38825d4656805d6e6ad95e4a2560901b7`. Main Worker version: `b179901c-3f65-4bcd-99a2-111ff00dafd9`; private signer Worker version: `db979fbb-bf27-4c29-92ad-2978a47eb1a0`. All 14 deployed API checks passed again at 21:36:49 UTC on 18 October. The engine remained in standby throughout; no mainnet deployment, approval or trade was broadcast.

At 21:40 UTC, the engine resumed after rollout: worker/signer observations were updating and the indexer committed confirmed block 27836180. The reported target was 92095075 (64,258,895 blocks still to inspect). This is active historical catch-up, not a fresh trading feed or a successful trade. A brief inactive-container interval during the rollout resolved before this observation. Read-only RPC throttling and D1 batch limits still govern throughput; no completion-time promise is made.
