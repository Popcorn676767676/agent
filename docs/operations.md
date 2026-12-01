# Operations and recovery

## Deployment layout

For the selected Cloudflare hosting target, use [the Cloudflare runbook](cloudflare.md). It combines indexer/worker in one engine container, serves web/API in another and requires external TLS PostgreSQL. The first Cloudflare release disables signing at the gateway configuration level. The Compose file below is a local integration alternative with live trading forced off.

Run PostgreSQL, web/API, indexer, worker and restricted signer as separate services. Static hosting alone cannot run agents. Keep the signer on a private host/network; bind it to loopback and terminate authenticated TLS/mTLS at a private proxy when the worker is elsewhere. The code's bearer token is a second authentication layer, not a substitute for network isolation.

The optional Docker Compose file provides PostgreSQL/web/indexer/worker only. Docker, a production PostgreSQL daemon and cloud deployment were not available or provisioned during this task. The configuration is source, not evidence of a deployed production service. Set a mounted database-password file outside the repository and matching `DATABASE_URL`; avoid command-line secret values. The included web container binds internally to `0.0.0.0` and exposes only host loopback. Put a TLS reverse proxy in front of it.

`APP_ORIGIN` must be the exact browser origin. Configure HTTPS for Secure cookies. Do not use permissive CORS, wildcard trusted origins or expose the signer publicly. Configure a least-privilege PostgreSQL service account and encrypted storage/backups. Dependencies are locked by `package-lock.json`; `npm ci --omit=dev` is used in the runtime Docker stage.

## Configuration

`.env.example` contains names only. Empty RPC, manifest or signer settings keep execution blocked. Never paste private keys or seed phrases into chat or browser fields.

| Name                                                     | Purpose                                                                                                                |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                           | PostgreSQL connection injected by deployment secret management; absent means single-process local PGlite               |
| `DATABASE_TLS`, `DATABASE_CA_FILE` | Production requires `verify-full`; optional trusted CA file for non-Cloudflare deployments |
| `DATABASE_URL_FILE`, `PONS_RPC_URL_FILE`, `SIGNER_AUTH_TOKEN_FILE` | Optional mounted secrets; cannot be combined with the corresponding inline variable |
| `TRUST_PROXY` | Trust exactly the immediately connected proxy only when `true`; Cloudflare strips forged forwarding headers |
| `VERIFIED_MANIFEST_JSON` | Environment-provided manifest alternative; combining it with a manifest path fails closed |
| `APP_ORIGIN`, `HOST`, `PORT`                             | Exact public origin, listener host and API port                                                                        |
| `PONS_RPC_URL`                                           | Official or reviewed chain-4663 execution RPC; use a resilient endpoint with archive capability for replay             |
| `PONS_START_BLOCK`, `PONS_CONFIRMATIONS`                 | Verified deployment backfill start and confirmation depth (default 12); do not skip historical Transfer data           |
| `VERIFIED_MANIFEST_PATH`                                 | Reviewed deployment addresses/code hashes and verification assertions; evidence snapshots are not activation manifests |
| `SIGNER_URL`, `SIGNER_AUTH_TOKEN`                        | Private restricted-signer endpoint and strong injected service token                                                   |
| `OPERATOR_KEY_FILE`                                      | Read-only orchestrator-mounted operator signing secret; never an owner seed or browser secret                          |
| `SIGNER_PORT`                                            | Loopback signer listener (default 3002)                                                                                |
| `LIVE_TRADING_ENABLED`                                   | Explicit real-signing gate; only the literal `true` enables consideration                                              |
| `ALERT_WEBHOOK_URL`                                      | Reserved for an operator-managed alert integration; no external notifications are sent by this build                   |
| `DATABASE_PASSWORD_FILE`                                 | Compose secret file path outside the repository                                                                        |
| `PONS_FORK_TEST`, `PONS_FORK_RPC_URL`, `PONS_FORK_BLOCK` | Opt-in local fork verification only                                                                                    |

`OPERATOR_ADDRESS` and `WALLET_FACTORY_ADDRESS` are reserved deployment inputs; the execution service uses the reviewed manifest as the authoritative source instead of trusting loose address environment variables.

`config/manifest.example.json` shows the required manifest shape. Its zero-address deployment placeholders are deliberately invalid and all approval assertions are false. Copy it outside source control, replace deployment identities only after verification, and supply an actual review record. Do not use the research evidence file as a deployment manifest. The parser rejects string booleans, zero addresses, missing contract pins and mismatched routing addresses.

## Health and monitoring

`GET /api/health` reports service heartbeats, scope and exact live-readiness blockers. It contains no private agent configuration. Authenticated `GET /api/metrics` reports the caller's agents and transaction states plus service heartbeats. Service failures create deduplicated, durable alerts in `service_alerts`; recovery resolves them. Authenticated `GET /api/alerts` exposes these factual service events. Metrics and structured database decisions can be scraped by the operator's monitoring system. This build does not provision a paid monitoring service or send alerts to an unapproved external destination.

Alert on stale heartbeat (>60 seconds), failed indexer/worker health, checkpoint lag, unresolved signer requests, expired/replaced/reverted transactions, reorg review, RPC failures and unexpected code hash changes. Use an external watchdog so a dead process cannot be responsible for reporting its own outage. The UI refreshes health and does not label a stale service as a healthy active agent.

Backend service failures stop active agents with an error; resumption requires review. A quiet strategy is not a failure. Skips are logged with factual reasons. Monitor decision-table growth and partition/retain old observations according to deployment needs; arbitrary deletion of required holder history is unsafe. Historical Transfer records and chain checkpoints are recovery inputs.

## Transaction recovery

1. Pause scheduling. Preserve the database, request identifiers, raw signed transaction access controls and RPC evidence.
2. For `signing`, query the existing restricted-signer idempotency record. Never issue a new unrelated signing request after a timeout.
3. For `signed`/`submitted`, look up the exact transaction hash and account nonce. The worker can recover the same exact bytes within their deadline; it never raises fees, changes recipients or silently replaces a transaction.
4. A nonce consumed by another transaction becomes `replaced_review`. An unobserved expired request becomes `expired`. Review actual wallet balances and canonical receipts before resumption.
5. Reverted trades are not fills. Reorged previously booked fills enter `reorg_review`; reconstruct cost basis from canonical history and compare balances rather than blindly replaying the trade.
6. Owner pause/revoke/withdraw previews remain available without an operational signer, provided the RPC and wallet deployment identity can be verified. The owner may also interact directly with the reviewed contract ABI through a trusted wallet.

No automated nonce replacement is implemented. This is an intentional fail-closed operational boundary. Pending actions may already be executable when scheduling is paused. On-chain revocation is a separate owner transaction and is also subject to ordering and chain confirmation.

## Backup and restoration

Use `pg_dump --format=custom` against the deployment's protected connection configuration and `pg_restore` into an isolated database. Inject credentials using standard protected PostgreSQL mechanisms, not shell command strings. Schedule encrypted backups, verify restore drills and retain checkpoints and signer idempotency records together. Restrict raw signed-transaction table access. Do not restore an old database and immediately enable signing: first reconcile all operator nonces, pending hashes, wallet permissions and canonical event history.

For local PGlite only, stop the application fully before copying `.data/postgres`. Never run multiple processes against that embedded directory. Production uses PostgreSQL, not a copied development database. Test fixtures and local fork state must never be imported as production fills.

The application acquires `.data/postgres.loopi.lock` before opening PGlite and releases it after a clean database close. A second process fails before touching database files. After an unclean stop, inspect the PID recorded in that file and verify that no application process still uses the directory. Only then remove the lock file; do not remove database files or automatically steal a lock. A stale lock is deliberately fail-closed. `npm run dev` does not watch/restart the backend because overlapping instances can corrupt an embedded database.

During implementation an older backend watcher overlapped a manual preview process and corrupted the development WAL. That test-only database was preserved at `.data/postgres-diagnostic-20261018`, and a new development database was initialized. The process-lock fix now has an automated close/reopen and concurrent-open regression test. The preserved data is ignored by Git and is not a production fixture.

## Unsigned deployment preparation

`npm run prepare:deployment -- venues` produces unsigned executor/quoter deployment requests. After explicit owner review and actual deployment, `npm run prepare:deployment -- factory <verified-executor-address>` produces the unsigned wallet-factory request. Neither command has a signer or broadcasting client. Independent source review, code/ABI matching, chain checks, fork/testnet verification and owner authorization must precede any real deployment. Verify constructor immutables and runtime code after deployment before constructing the activation manifest.
