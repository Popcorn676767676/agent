# Current execution work — 19 October 2026

See [execution integration](execution-release.md) for the newer private signer provisioning, explicit live-release implementation, D1 signing/indexing changes, owner deployment preparation and outstanding external verification. The owner has lifted the former infrastructure budget restriction. Historical statements below about a not-yet-created signer and a zero-extra-spend constraint no longer describe the current work.

# LOOPI Cloudflare D1 release — 18 October 2026

This section supersedes the earlier PostgreSQL handoff retained below. The owner explicitly requested all database storage on Cloudflare D1, including adaptation of the trading engine. Telegram remains postponed and no additional paid plan was authorized or enabled.

## Current deployment

- Application: https://loopi.loopi-agent-studio.workers.dev. The legacy studio still hands visitors here; its old API remains closed.
- Native database: `loopi-execution`, ID `605071f6-b007-4887-badc-4e4ba12e78b0`, region EEUR. This is **Cloudflare D1 (SQLite), not PostgreSQL**.
- Private database Worker: `loopi-database`; no workers.dev or preview route. Only authenticated service-binding traffic is accepted. D1 credentials are not a Cloudflare account token or a wallet key.
- Both existing web and engine container configurations use `DB_BACKEND=d1` and immutable image `sha256:515387f513a41a9d7e48b6ea9b64b69eddf1a258f9727a1477c8334095fcb337` in the existing LOOPI Cloudflare registry.
- Application code deployment version: `99fea3fc-a6b8-4bca-a18a-a5afcb0278bd`. Current version after removal of the Neon secret: `a734572a-9db2-4dc5-8142-b5e14257a5a1`.
- Main Worker secrets are now only `D1_AUTH_TOKEN` and `PONS_RPC_URL`. `DATABASE_URL` was deleted after successful D1 verification. Neon is no longer used by the deployed application; its unchanged database and ignored local export are retained as recovery sources.
- `BACKGROUND_ENABLED=false`, `ENGINE_PREFLIGHT=false`, `TELEGRAM_ALERTS_ENABLED=false`; live signing remains disabled. No new container service was created and no mainnet transaction was sent. Existing container usage and D1 usage remain subject to Cloudflare's metering.

## Data migration

Writes were temporarily blocked at the gateway, then a read-only repeatable-read PostgreSQL snapshot was exported. The unused D1 destination was required to be empty. All 19 application tables were compared row-for-row using normalized content hashes before switching the runtime. The initial target-count query exceeded D1's compound-SELECT limit; it was changed to separate statements before the import proceeded.

Verified snapshot SHA-256: `44b220447409ad60a009f8cb51f847a9d9035f04cb0c852f55ec9b50addc4a75`, confirmed at 20:46:16 UTC. It contains 10 agent records (including archived QA records), 16 configuration versions, 10 jobs, 10 creation-idempotency records, 12 authentication nonces and one existing session. The other 13 tables were empty. There were no positions, transactions or signer requests to migrate. Owner relationships, full version history and the existing canonical-origin session were preserved.

Private evidence: `artifacts/neon-to-d1.json`, timestamped `neon-backup-*.json`, `artifacts/neon-to-d1.sql` and `artifacts/d1-migration-report.json`. These files contain private data and stay ignored. Do not commit them. The source database was not modified by the migration. After cutover, D1 is authoritative; switching back to the old Neon snapshot would discard subsequent changes and is not a valid rollback.

## Database and engine changes

`server/d1-db.ts` implements the application's SQL operations over the private D1 binding. Each transaction reads from the primary and records a global data revision. Writes are buffered and committed in one D1 batch with a revision CHECK guard. A conflict rolls back the entire batch. All application mutations advance that revision atomically. This protects job claims, settings versions, intent registration, receipt settlement and idempotency when workers overlap.

Callbacks perform all reads before writes; unsupported read-after-write use throws instead of returning stale state. Pure database callbacks retry only a definite revision conflict, at most four retries. The signing callback explicitly disables retries. Timeouts and transport errors never automatically retry a commit or signer callback because the outcome may be ambiguous. PostgreSQL lock sentinels are replaced by the revision guard, not silently ignored without replacement.

Money is stored as decimal TEXT and aggregated with JavaScript BigInt. It never uses SQLite floating-point sums. D1 integer-affinity fields receive validated safe integers; JS numeric bindings are converted to integer text to avoid `10.0` becoming an invalid token amount. JSON, booleans and UTC timestamps retain the application contract. Unknown financial SQL fails closed.

The API, indexer, worker and prepared private signer support D1. Reorganization rollback reads the retained ancestor before buffering deletes; versioned edits read their result after commit. The indexer limits each D1 block window to five blocks. A batch exceeding 400 statements fails without advancing its checkpoint. Supporting unusually busy blocks, reducing global-revision contention and scaling beyond this bounded implementation require further work, not a claim of unlimited capacity. Do not directly mutate live tables through the dashboard/CLI: all operational writes must use the revision protocol; admin migration writes are performed only while application writers are stopped.

Container startup installs the private D1 route before Node's first schema probe. A recorded backend change forces the existing container to restart; merely changing a Worker variable is insufficient to replace a running process's old database connection.

## Verification and remaining limits

- Full regression suite: **125 passed, 1 optional fork test skipped**.
- D1-specific run: **36 passed**, covering signed login, CSRF, ownership, concurrent creation and job claims, exact large amounts, simultaneous receipt settlement, reorganization rollback, replay rejection, stale-revision rollback, denied SQL/DDL and no automatic retry after ambiguous commits or external signing callbacks.
- A subsequent focused D1 run passed 7 checks, including confirmed index batches and rollback without checkpoint advancement when a block exceeds the atomic batch limit.
- Post-change hosting/launch checks: **15 passed**. Type checks and production build passed.
- Public API checks passed at 20:49:08 UTC with `EXPECT_D1=true`; the runtime reported `storage=cloudflare-d1`. Public desktop Chrome and iPhone 13 checks passed at 20:49:43 UTC (old-address handoff, login, save, reload, responsive layout, wallet blockers, archive and logout).
- After deleting `DATABASE_URL`, public health still returned HTTP 200 and `storage=cloudflare-d1`. The live-trading status remains `blocked` for the previously documented contract/review/signer/execution prerequisites, not for a missing Neon account.
- Application tests and database migration do not constitute independent contract review or public-testnet approval. The private signer is still not deployed; full backfill/operating-cost acceptance, contract deployment, owner financial approval and operational recovery acceptance remain outstanding. Moving the database does not itself start trading.
- The image reuses the prior release's OS/dependency layers; no new vulnerability scan of this digest is claimed. Previously disclosed OS applicability review remains open.

## Deployment and maintenance

Use `wrangler.database.jsonc` for D1 schema migrations and the private Worker. Put its service token into the encrypted secret store for the database Worker and consuming service Workers. Never expose a public SQL route. Build/push a reviewed immutable runtime digest, then use `scripts/prepare-cloudflare-release.mjs` to prepare the main configuration. The private signer profile retains the database binding but must not be deployed or activated without its outstanding acceptance/cost prerequisites.

`npx vitest run --config vitest.d1.config.ts` runs the actual local D1 implementation. `EXPECT_D1=true` enables the backend assertion in the public deployment-check script. `scripts/migrate-to-d1.ts export|apply|verify` is for a reviewed migration only and requires gateway maintenance mode; the completed migration must not be rerun against a live, nonempty destination.

PostgreSQL and PGlite adapters remain for local development, historical tooling and tests. They are not an external database requirement of the deployed Cloudflare application.

---

# Historical handoff before the D1 migration

The following records describe the earlier release, not the current storage configuration.

# LOOPI launch handoff — 18 October 2026

## Current public release

Canonical application: https://loopi.loopi-agent-studio.workers.dev

The old address, https://loopi-studio.loopi-agent-studio.workers.dev, now hands visitors to the canonical application. Its API returns `409 STUDIO_MOVED` and accepts no writes. Users sign in again with the same wallet; sessions are deliberately not copied between origins. A browser-only draft on the old address can be downloaded before continuing and imported through the new studio's templates dialog.

Wallet authentication, persistent agent creation/editing, configuration history and agent management are connected to Neon PostgreSQL. This is **not yet an operational live-trading service**. Trading-wallet deployment, restricted signing and continuous execution remain unavailable for the reasons below. No mainnet financial transaction was submitted.

The owner postponed Telegram and retained the earlier **no additional spending** constraint. No new cloud service or paid plan was added. Updating existing containers does not make their ongoing metered usage free; continuous execution remains off.

## Release and migration evidence

- Runtime image: `registry.cloudflare.com/6c4e2529b633191e7377f2324122c3ae/loopi-runtime@sha256:555a9b3ed119752e5fa662b46ff71c9f5f297ab3c30d5da779eae1c327751fc3`.
- Main Worker version: `65dc6859-3954-46c3-8b67-45a4335238f7`.
- Legacy handoff Worker version: `4000fb68-abea-4e57-8d19-49cdcfb85ac7`.
- Existing web container application: `a03f2792-a9a1-4980-90f2-52071b04de17`; existing engine application: `a03e801f-3a71-4b1e-84f6-587950b237ca`.
- `BACKGROUND_ENABLED=false`, `ENGINE_PREFLIGHT=false`, `TELEGRAM_ALERTS_ENABLED=false`. Main cloud configuration hard-disables live signing. No private signer binding or cloud signer has been deployed.
- Database migrations 001–005 are applied. Neon account/CLI access was declined; only the authorized application database connection was used, with verified TLS. Database and RPC values remain encrypted Cloudflare secrets, absent from Git and this document.
- Frozen D1 snapshot: **2 agents and 3 configuration versions**. SHA-256: `5974937c315374b3d03fe65cadb18d785d0bd184b9bc0cfd9536475c2d5b1e3c`.
- Atomic import committed both agents and all three historical configurations under their original owners. The post-import validation found 2 exact existing agents and 0 new inserts. No sessions, wallets, active trading state or financial approvals were imported. Original D1 rows remain available for recovery.
- Private local backup: `artifacts/studio-export-1792354444002.json`; latest export and validation report are also under ignored `artifacts/`. These contain user data and must not be committed.

## Verification

- Full unit/integration suite: **119 passed, 1 optional fork test skipped**. After the final small changes, the 16 migration/security/worker checks passed again. `npm run build` passed.
- Browser coverage: 16 existing desktop/mobile checks and 6 added handoff/draft-export/import checks passed, in separate runs.
- Final public API verification passed at **20:22:30 UTC**: database liveness, real authentication signature, secure cookie, replay rejection, session persistence, CSRF protection, idempotent save, unauthenticated isolation, versioned edit, stale-edit rejection, blocked activation, archive and logout.
- Final public desktop Chrome and iPhone 13 checks passed at **20:23:28 UTC**: old-address handoff, wallet login, agent creation, explicit wallet prerequisites, reload, responsive width, absence of JavaScript errors and logout. The successful checks archive their unfunded test configurations. Financial signing is prohibited in the browser fixture.
- Reports: ignored `artifacts/execution-deployment.json` and `artifacts/execution-browser.json`; screenshots under `test-results/execution-*.png`. Light-theme wallet UI was visually inspected.
- The initial browser smoke attempt checked the list before the save response completed. Its test now waits for the actual POST response and detail page; the repeated desktop/mobile checks passed.
- The immediately preceding runtime image (`dab03519…`) was scanned with Trivy using an exported archive, without mounting the Docker socket. Report: `artifacts/container-vulnerabilities-unified-studio.json`: Debian 1 critical, 56 high, 87 medium, 83 low, 1 unknown; 0 reported available fixes; Node package findings 0. The final runtime retains the same OS/dependency layers, but that report is **not a new scan of the final image**. OS applicability review remains open. Debian says CVE-2023-45853 concerns MiniZip code not built into its Bookworm zlib binaries: https://security-tracker.debian.org/tracker/CVE-2023-45853.

## What changed

The D1 migration validates strict schemas, canonical configuration hashes, complete history, owner identity and existing-row equality. A PostgreSQL advisory lock and transaction prevent partial import; conflicting target data aborts without overwriting it. Dry-run exercises insertion and rolls it back.

The API no longer needs signer credentials in its web process. It checks recent authenticated signer observations recorded by the execution service. Wallet preparation and trading readiness are separate checks; missing deployment evidence is visible in the wallet dialog. New agents open wallet setup instead of failing with a generic activation message. Emergency wallet controls retain their independent verification path.

Signer health and recovery use approved transport URLs, authentication, bounded timeouts and rejected redirects. These checks do not enable cloud signing. The isolated signer preparation and optional notification queue are described in [private-services.md](private-services.md).

## Remaining live-trading work

1. **Reviewed, deployed contracts and public-testnet evidence.** LOOPI's wallet factory, executor and quoter are not deployed and approved in a verified manifest. Independent review and compatible public-testnet lifecycle testing remain required. The official PONS disclosure previously checked in this preparation says its audits are unfinished and directs test-network access questions to its support: https://docs.ponsfamily.com/v2#audits. No message was sent on the owner's behalf. Local/fork tests are not independent review or public-testnet evidence.
2. **Private operator deployment and activation implementation.** The prepared isolated signer is intentionally keyless. A reviewed operator-key provisioning/activation release, private cloud connection verification and separate deployment are still required. Never put an operator key into the API/frontend environment or chat.
3. **Affordable chain ingestion and continuous execution.** Alchemy RPC is connected and historical probes passed, but its observed log-query limit is 10 blocks. The verified factory boundary is block **26841846**, leaving tens of millions of blocks to ingest. Quota, storage, throughput and recovery must be assessed before full backfill. Do not use the current head as a fabricated starting checkpoint. The engine has not been started under the zero-extra-spend constraint.
4. **Operational acceptance.** Deployed restart/overlap recovery, database backup/restore, monitoring and remaining OS vulnerability applicability need acceptance. Telegram is optional and postponed; it is not a prerequisite to continue core engineering.
5. **Exact owner authorization.** Owner address: `0x669513beb2276E671780c6A6f75E3859915f0CaA`. It is already known and is not transaction approval. After the previous requirements are satisfied, the owner must review exact deployment gas, funding, permitted markets, limits and policy expiry in the wallet. No seed phrase or private key is needed in chat. Do not request trading deposits before that path is ready.

The outstanding items include implementation, deployment, external review and an unresolved operating-cost constraint. They cannot be reduced to “connect your wallet” or cleared by changing readiness flags.

## Repeatable operations and rollback

- `npm run check:launch -- --online` performs a read-only inventory. It does not migrate, activate, fund or trade; a nonzero exit is expected while prerequisites remain open.
- `node scripts/prepare-cloudflare-release.mjs <immutable-image-reference>` prepares release configuration, without uploading or enabling anything. Do not add `--private-signer` until that separate deployment and its cost are authorized and ready.
- Legacy migration sequence, for a future reviewed migration only: prepare/deploy `freeze`; run `node scripts/export-studio.mjs`; run `npx tsx scripts/migrate-studio.ts` dry-run; then `--apply`; validate again; prepare/deploy `redirect`; run public API and browser checks. This release already completed those operations.
- Do not restore legacy D1 writes after users have edited the new database: that would split their data. For a UI/runtime rollback, keep the old address in handoff mode and keep PostgreSQL authoritative. Retain backups and additive schema migrations.
- Never publish ignored export files, secrets, provider URLs or signing material. Never set review/testnet flags merely to make the UI pass.
