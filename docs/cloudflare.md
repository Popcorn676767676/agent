# LOOPI on Cloudflare

Current update, 2026-10-18: the canonical application is deployed at https://loopi.loopi-agent-studio.workers.dev using the existing Containers and a private Worker bound to the native `loopi-execution` D1 database. Neon has been disconnected. Workers Paid was purchased by the owner earlier; no additional paid plan was enabled. Live trading remains gated. Follow [the current D1 launch handoff](launch-handoff.md) for deployment, migration evidence and limitations. The sections below describe the older studio and alternative PostgreSQL setup and must not be used to undo the current database migration.

## Free public studio

Public address: **https://loopi-studio.loopi-agent-studio.workers.dev**. The deployment uses `wrangler.free.jsonc`, Worker `loopi-studio`, static assets and D1 database `loopi-studio` bound as `DB`. An hourly trigger cleans expired authentication metadata; it does not trade. There are no Containers, Durable Objects or signer secrets. Cloudflare assigned the `workers.dev` domain; no custom domain or Workers Paid upgrade was purchased. Worker/API and D1 usage remain subject to free-tier limits. See [static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) and [D1 implementation](cloud-studio.md).

Visitors can configure an agent, save/reload a browser-local draft, authenticate by wallet signature, persist/version agent settings in D1 and use the explicitly synthetic Test lab. The banner distinguishes connected authentication/storage from unavailable trading-wallet creation and execution. `/api/livez` verifies database connectivity; `/api/health` reports `deployment: cloud-studio`, wallet/cloud-storage capabilities and remaining trading blockers. The old explicit `studio-only` fallback remains for deployments missing DB/origin configuration.

```sh
npm run cloudflare:free:deploy
```

This builds the application and updates the free public studio. It does not deploy the paid Containers configuration. The original `wrangler.jsonc` and `cloudflare:deploy` remain the separate, unactivated full-backend target. Free studio publication does not remove the [live-trading prerequisites](activation.md).

Initial public version: `8186dc56-e044-4ed0-a0e2-ba4f0dee99f7`. Validation before publication: application/Worker typechecks and build, 19 relevant unit tests, 14 desktop/mobile browser tests, and free Worker dry-run passed.

Current D1-enabled version: `5a7cdc4d-d66a-4a37-b664-9e2d15d30325`. Remote migration `0001_studio.sql` succeeded. Public HTTPS now responds successfully with certificate validation enabled. `scripts/check-cloud-studio.ts` passed against the deployed API: actual signature login, replay rejection, cookie session, idempotent create, versioned edit/reload, unauthenticated rejection, blocked activation, archive and logout. One clearly labelled test configuration was archived under an ephemeral test owner. Earlier initial-subdomain TLS failures are historical; their root cause was not established.

## Connected account — 2026-10-18

The local Wrangler CLI is authorized through Cloudflare OAuth. Its encrypted credential file is outside the repository; the encryption key is held in Windows Credential Manager. Configuration pins the selected account ID (a nonsecret identifier). No OAuth tokens are committed or copied into containers. The granted scopes cover account/user reads, Workers scripts/routes, log reads, Containers/Cloudchamber management and D1 writes. The owner explicitly approved the D1 scope extension and confirmed official OAuth authorization before database creation.

Read-only API checks confirmed that the full-backend `loopi` Worker has not been deployed. The separate `loopi-studio` free Worker above is published. The Containers API currently refuses access because **Workers Paid is not enabled**. The owner must enable the plan before any container deployment. Billing changes were not made. Docker, a configured public origin, external PostgreSQL and production RPC are still needed for the full backend as described below. A purchased domain is not necessary for the free studio.

Source is stored in the private [Looopppp1/LOOPI repository](https://github.com/Looopppp1/LOOPI). Local CLI authorization does not authenticate GitHub Actions or Cloudflare Builds; no automatic deployment pipeline or CI token was configured. The local commands are:

```sh
npm run cloudflare:status
npm run cloudflare:check
# After the documented prerequisites and deployment authorization:
npm run cloudflare:secret -- DATABASE_URL
npm run cloudflare:secret -- PONS_RPC_URL
npm run cloudflare:deploy
```

Edit nonsecret variables in `wrangler.jsonc` and deploy the reviewed configuration. Secret commands prompt interactively and never require a value in the command line. GraphQL Analytics is for analytics queries; Wrangler uses Cloudflare management APIs for deployment and configuration. This workstation can make authorized future changes while OAuth access remains valid; re-authentication may be required if it is revoked.

## Architecture and launch scope

```text
Browser → Cloudflare Worker → WebContainer (Node API + built React application)
                                    ↓
                         external PostgreSQL over verified TLS
                                    ↑
Cloudflare Cron + Durable Object alarm → EngineContainer (indexer + worker)
```

The Worker routes only the canonical HTTPS origin. It removes client-supplied forwarding headers, passes the Cloudflare-observed IP to the API, disables API caching and returns generic errors. Engine HTTP endpoints are not publicly routed. Fixed Durable Object names and one container instance per class are intentional; do not introduce per-user engine instances.

The engine is disabled initially. Once enabled, a 30-second alarm keeps it warm and a one-minute Cron Trigger can recover a lost alarm. Startup probes only GET endpoints; mutating user requests are never automatically replayed. These mechanisms do not guarantee uninterrupted execution: deployments and outages can interrupt containers. PostgreSQL preserves jobs, receipts and checkpoints. Deployment overlap, restart and recovery still require testing against the actual service before any live release.

**This first Cloudflare release cannot sign trades.** `cloudflare/settings.ts` hard-codes `LIVE_TRADING_ENABLED=false` and does not forward signer credentials or operator keys. Adding a dashboard flag cannot bypass this boundary. A future reviewed live release needs the isolated signer, reviewed manifest, verified contract deployment, testnet evidence and owner authorization described in [activation](activation.md). The wallet authorization warning cannot be fixed by hosting alone.

Cloudflare Containers requires Workers Paid; compute/storage costs are additional. Container disks are ephemeral, so embedded PGlite is development-only. D1 is not a drop-in replacement for this PostgreSQL schema. This setup uses a managed external PostgreSQL service with publicly trusted TLS certificates and backups, not a local database file inside a container. See [Cloudflare Containers](https://developers.cloudflare.com/containers/), [architecture](https://developers.cloudflare.com/containers/concepts/architecture/) and [pricing](https://developers.cloudflare.com/containers/platform/pricing/).

## What the owner must provide

| Item | Needed for | Safe information to share in chat |
|---|---|---|
| Cloudflare account with Workers Paid and Containers access | Hosting | Confirmation that enabled; no account password |
| Canonical HTTPS origin | URL and wallet sign-in binding | Prepared `loopi.loopi-agent-studio.workers.dev`; custom domain optional |
| Managed PostgreSQL | Accounts, agents, jobs and transaction history | Provider, region, plan and backup policy; not the connection string |
| Production Robinhood Chain RPC, chain 4663, with archive/log access | Token discovery and historical indexing | Provider and limits; not the API key |
| Verified PONS factory deployment start block | Complete event backfill | Block number and evidence/source |
| Docker Desktop/compatible Docker daemon on the build machine | Build Linux/amd64 images | Confirmation it is running |
| Monitoring/incident contact and backup retention | Operating the service | Chosen monitoring destination; webhook is secret |

Start with the hosting plan and database/RPC access. A purchased domain is not required. Secrets go into the selected host's secret store through its dashboard or interactive CLI prompts. Never send seed phrases, private keys, PostgreSQL passwords or API keys in chat, commit them, or put them in frontend `VITE_*` variables. No OpenAI/LLM API key is required by LOOPI. See [the execution handoff](launch-handoff.md) for remaining code and review work as well as infrastructure costs.

Robinhood documents its public RPC as rate-limited and unsuitable for production workloads. Use a production provider and verify historical `eth_getLogs`/archive coverage before backfill: [official connection guide](https://docs.robinhood.com/chain/connecting/).

## Configure and verify locally

1. Install Node.js 24 and Docker with Linux containers; ensure `docker version` succeeds. Run `npm ci`, `npm run build`, `npm test`.
2. `wrangler.jsonc` prepares `APP_ORIGIN=https://loopi.loopi-agent-studio.workers.dev` with `workers_dev=true`. This separate target is not yet deployed and does not change the existing studio. To use an optional custom domain instead, set the exact origin and add a route, for example:

   ```json
   "routes": [{ "pattern": "app.yourdomain.com", "custom_domain": true }]
   ```

   For a custom-domain-only deployment, use `workers_dev=false`; keep `preview_urls=false` in either case. Set `PONS_START_BLOCK` only after independently verifying the deployment block. Keep `BACKGROUND_ENABLED=false` until the database and RPC are working.
3. For optional local connection checks, place `DATABASE_URL`, `DATABASE_TLS=verify-full`, `APP_ORIGIN`, `PONS_RPC_URL`, `PONS_START_BLOCK` in a private ignored `.env`. Then run:

   ```sh
   npm run check:hosting
   npm run check:hosting -- --online
   ```

   The second command performs read-only PostgreSQL connectivity and chain-ID checks; it does not prove archive access or contract identity. Missing manifest is expected before contract verification. The script reports check names without connection strings.
4. Run `npm run cloudflare:check`. This builds the images and bundles the Worker in dry-run; it does not publish. On a machine without Docker, `npm run cloudflare:check -- --containers-rollout=none` checks only Worker packaging and configuration, not images or container runtime.

TLS is required in production with `rejectUnauthorized=true`; URL parameters cannot silently downgrade it. Use a direct or session-pool PostgreSQL endpoint with migration advisory-lock support. Maximum pool size is five per Node service (ten across web and engine), plus separate administration connections. Provision headroom and confirm provider connection limits. Migration DDL is serialized in a transaction with a PostgreSQL advisory lock. Validate migrations and restore on staging first.

## Publish only after owner authorization

The following steps change the Cloudflare account and may incur charges; they have **not** been run here.

```sh
npx wrangler login
npx wrangler secret put DATABASE_URL
npx wrangler secret put PONS_RPC_URL
npx wrangler deploy
```

Enter secret values at interactive prompts, never as command arguments. Set nonsecret variables in the checked-in config so later deployments preserve them. The container receives only explicitly allowlisted values through the native Container API. No `.env`, `.dev.vars`, `secrets/`, `.data/` or private deployment artifacts are copied into the image. See [Cloudflare secret handling](https://developers.cloudflare.com/containers/examples/env-vars-and-secrets/) and [native container API](https://developers.cloudflare.com/containers/api/durable-object-container/).

After site/database checks, set `BACKGROUND_ENABLED=true` in `wrangler.jsonc` and deploy again to start read-only indexing. Do not change the fixed Durable Object names on upgrades. Disabling the variable stops the engine on the next Cron/alarm; it is not an instantaneous emergency stop for a future live-trading implementation.

## Acceptance checks after deployment

- `GET /api/livez` returns 200 only while PostgreSQL is reachable. This is service liveness, not trading readiness. `GET /api/health` should still report `blocked` while signing/prerequisites are absent.
- The domain loads the light LOOPI UI. Wallet sign-in uses that exact domain, a secure HTTP-only session cookie and CSRF validation. Wrong-origin state changes are rejected. No approvals/funding are needed to verify sign-in.
- Save an agent, restart the web container, and confirm it persists. Test a second user's isolation.
- Enable indexing with the verified start block; inspect heartbeats/checkpoints, RPC limits and backfill progress. Close all browser tabs and confirm the engine remains healthy.
- Restart the engine during a staging job, test a deployment overlap, restore PostgreSQL to a separate database and inspect jobs/receipts before accepting recovery. Run this with test fixtures; no live trades are authorized.
- Add an external monitor for `/api/livez` and a separate heartbeat/lag alert. Cloudflare logs alone are not an alert destination. Confirm backup restore, billing notifications and a rollback procedure.

Rollback requires redeploying the prior known-good application and disabling the background engine while reconciling state. Never delete PostgreSQL or Durable Object namespaces as a rollback mechanism. Use backward-compatible migrations; restore a backup only under an explicit recovery plan.

## Validation and current blockers

Local TypeScript/application build and Worker-only Wrangler dry-run have been checked. Full image dry-run currently stops because Docker is unavailable on the supplied machine. The free D1 studio is deployed and verified over public HTTPS, but Containers, external PostgreSQL/TLS, deployed engine alarms and remote recovery are unverified. The existing dependency-audit findings remain documented in [test results](test-results.md); image/runtime dependency verification remains part of release acceptance.

The checked-in `compose.yaml` is a local integration alternative with live execution forced off; it is not the Cloudflare deployment manifest. The current isolated signer entrypoint remains loopback-only and requires a mounted operator secret. A Cloudflare signer transport/key-management integration is not included in this first release and is a remaining live-trading blocker.
