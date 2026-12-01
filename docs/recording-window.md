# Isolated current market window for recording

Prepared locally on 23 October 2026 and deployed to Cloudflare after explicit user authorization. The additive market-table migration and ordinary index writes were applied; no mainnet transaction or agent activation was performed.

## Behavior

`MARKET_DATA_MODE=recording-window` selects six separate `recording_*` market tables in the existing database. The original `live_*` history, checkpoint, agents, wallets, positions and financial records are preserved. The engine indexes this current window instead of the old backlog while recording mode is enabled; old backfill is paused, not reported as complete.

On first initialization only, fix a new canonical anchor 1,000 blocks before the confirmed head. Import at most eight recently indexed market identities plus all existing held markets (maximum 32 in total), verify their factory provenance on chain, and derive their pool identities. Do not import old snapshots, price samples or transfer history. Unknown held markets block initialization. Active agents and pending signing/signed/submitted operations must be paused/reconciled before initialization; the transaction checks that condition again before committing. No agent is started automatically.

The normal indexer then reads and atomically commits every block range from this new anchor. A fresh checkpoint and healthy index heartbeat are still mandatory. Restarts resume the same recording checkpoint; they do not reset it to hide later outages. Reorg validation and private D1 checkpoint guards apply to the new namespace as well as the old one.

Early Bird already evaluates fresh on-chain state and quotes without requiring a historical price signal, so it can use this window. Other strategies retain their existing sample/cohort requirements. Old seeded markets explicitly lack complete transfer coverage and cannot manufacture Dip Hunter retention. Current quotes, wallet authorization, balances, spending limits and submission reconciliation are unchanged.

## Local evidence

- `artifacts/recording-window-local.json`: real free RPC reads against chain 4663, isolated in-memory PGlite storage seeded with public market identities. New coverage synchronized in 32.1 seconds; subsequent checkpoint ages were approximately 4–6 seconds. Original checkpoints and all 3,547 old market identities were unchanged. A real current market passed Early Bird evaluation using a synthetic account balance for this read-only decision test.
- Selected token: `0xfc483d90946ecc6ef18280b58cbbdfc77b35d56b`.
- `artifacts/recording-window-fork.json`: local Hardhat fork at block 95,948,317, ephemeral keys and funded local balances. The v4 self-funded agent wallet bought that same token through EntryPoint and sold the entire acquired balance. Both operations succeeded; operator ETH balance stayed zero. Hashes in this report exist only on the local fork and must never be presented as mainnet transaction evidence.
- Tests cover namespace isolation, old history preservation, startup provenance failure, fresh coverage readiness, held positions, refusal to initialize over active agents, failed-range checkpoint preservation and inability to use a recording checkpoint guard for financial/old-history mutations.
- Final verification: 73 tests across seven files passed; both TypeScript checks and the production frontend/server build passed. The frontend asset remains `index-G1OFvFph.js`; no product UI change is part of this mode.

The local timings are not a Cloudflare readiness guarantee. Neither live agent activation nor mainnet inclusion has been tested by these probes. Owner confirmation and activation remain manual. No new paid RPC subscription or additional container service is required; normal network gas and existing hosting usage still apply.

## Scoped publication, only after explicit approval

1. Recheck the running configuration and absence of active agents/unreconciled operations. Preserve owner-only `/recording` access and public placeholders.
2. Apply the additive `cloudflare/d1-execution/0006_recording_markets.sql` migration; update the private database service with the recording checkpoint guard enum and prefix restriction.
3. Prepare narrow release overlays against the currently deployed web and engine bundles, including only the fresh-window routing/bootstrap, migration precondition, readiness mode, and previously locally tested RPC interval/header-batch correction. Include `db/010_recording_markets.sql` in any PGlite/Postgres image. Keep signer identity, credentials, manifest, transaction rules and UI unchanged.
4. Set `MARKET_DATA_MODE=recording-window` and `ENGINE_RPC_MIN_SPACING_MS=50` on the existing service. Web/signer RPC budgets remain at 250 ms; history, archive and Pimlico limits remain independently paced. Do not add engine replicas.
5. Wait for actual current coverage, signer and worker readiness, then recheck owner/public routes. Only after that may the owner authorize/start the recording agent and confirm actual transactions.

Do not switch back to stale live coverage with an open recording position. Keep current mode running for exits; resume the original backlog after the recording agent is paused and pending transactions/positions are settled. Retain both datasets. A scope switch must never erase fills, hash links, permissions or holdings.

## Deployment and live verification

- Private database worker version: `e22cf750-a1fc-441f-99ee-2ba87871694f`.
- Final application worker version: `856c6eb3-030c-40ef-8216-66c4aca309d3`.
- Web image: `sha256:846bf5cb4ef287df52bb82802b2fcff4e396fcd551bdfd34129318349468ec71`.
- Engine image: `sha256:220d60562f8f30cf74d0512824220bb398e4d13c8dfd3b05ee3d2900bf492782`.
- Signer image, keys, frontend asset and owner/public access policy unchanged. Current deployment configuration is `artifacts/wrangler.execution.json`; pre-switch configuration is `artifacts/wrangler.before-recording-window.json`.

Deployment verification found that the gateway's explicit environment projection omitted archive RPC, Pimlico provider and RPC pacing settings. These are now forwarded by `cloudflare/worker.ts`; `tests/container-settings.test.ts` exercises the actual gateway class through a mocked Cloudflare host and asserts the values passed into container startup. Fifteen gateway/hosting tests and both TypeScript checks passed after this correction.

At 13:00 UTC the public health endpoint returned `status=ready`, `walletSetupReady=true`, and no blockers, with healthy indexer, worker, signer and market collectors. Repeated checks confirmed readiness. The recording checkpoint was block 95,959,003, four seconds old, under its fixed anchor 95,956,344. The old live anchor remains 92,129,971 and its paused checkpoint remains 94,172,706. The three existing positions were retained as observable market identities. Agent statuses remained 37 archived, 2 draft and 15 paused; no agent was activated by deployment.

All eight desktop/mobile public-placeholder/owner-entry browser checks passed after the final restart. Exact frontend verification and a real ephemeral non-owner login confirmed studio API denial. Evidence: `artifacts/recording-window-live.json`, `artifacts/recording-window-browser-check.json`, and `artifacts/recording-window-overlay-check.json`. The latter repeats real RPC synchronization using the exact scoped engine overlay (36 seconds to synchronize, approximately four-second checkpoint age), not only source modules.

The site is technically ready for the owner to confirm wallet setup and start an Early Bird recording agent. Mainnet trade inclusion and actual transaction hashes still require the owner's manual financial actions; local fork hashes are not production evidence.
