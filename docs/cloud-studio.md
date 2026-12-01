# Wallet login and cloud saving on Workers + D1

This adapter upgrades the free static studio with actual wallet-signature authentication and persistent agent configurations. It uses `cloudflare/studio-api.ts`, the D1 migration in `cloudflare/d1/`, and the existing React UI. The PostgreSQL execution engine remains separate; D1 is not presented as a migration of the live trading ledger.

## Security and data

- Challenges bind the exact HTTPS application origin, chain 4663, wallet address, random nonce, issuance and five-minute expiry. The server verifies the personal-sign signature; it never accepts a browser-asserted address as authentication.
- One atomic D1 update consumes a challenge before verification. Simultaneous replays cannot issue two sessions. A rejected signature also consumes the nonce.
- Sessions use random 256-bit tokens; only SHA-256 hashes are stored. The host-only session cookie is Secure, HttpOnly, SameSite=Strict and expires after one day. Server-side logout invalidates it. State changes require both the canonical Origin and the session's CSRF token.
- Every agent operation is owner-scoped. Creation is idempotent per owner/request ID, including concurrent retries. Optimistic version checks prevent lost edits; SQLite triggers record configuration history in the same transaction as each mutation. User input is validated with the shared schema. Bodies are limited to 16 KiB and there is a 100-agent-per-owner cap.
- D1 counters rate-limit challenges, verification and authenticated API traffic across Worker instances. An hourly cleanup removes expired challenges, sessions and counters in bounded batches. There is no scheduled trading.
- D1 holds public wallet addresses, user-entered profiles/configuration history, nonce messages and session metadata. It does not hold private keys, seed phrases, signed financial transactions or token approvals. Operational errors are generic; secrets and signatures are not logged.

## Deployment status

The owner explicitly approved D1 database creation/modification access and completed official OAuth authorization on 2026-10-18. Database `loopi-studio` was created, migration `0001_studio.sql` applied, and Worker version `5a7cdc4d-d66a-4a37-b664-9e2d15d30325` published. Real public HTTPS signature login and save/edit/reload checks passed; see [verification results](test-results.md). No paid plan or financial transaction was enabled.

## Activation procedure

The implementation is locally tested before requesting cloud access. The initial attempt to add `d1:write` was rejected by automatic approval review because expanding persistent OAuth rights needs explicit owner consent. Do not retry without that consent. This OAuth scope permits D1 creation/modification across the selected account, not only the new LOOPI database. Paid services and financial actions remain outside this operation.

After explicit consent and official OAuth approval:

1. Grant `d1:write` in addition to the existing Wrangler scopes, preserving encrypted credential storage.
2. Create the free `loopi-studio` D1 database (first check for an existing matching database to avoid duplicates).
3. Add its real `database_id`, binding `DB` and `migrations_dir: cloudflare/d1` to `wrangler.free.jsonc`. Do not commit a fake or placeholder ID. Set `APP_ORIGIN=https://loopi-studio.loopi-agent-studio.workers.dev` and the hourly cleanup trigger.
4. Apply the reviewed migration to that new database, build, run the free Worker dry-run, and publish the same `loopi-studio` Worker. Do not apply these SQLite migrations to the PostgreSQL execution database.
5. Verify `/api/livez` shows database connectivity and `/api/health` reports `deployment: cloud-studio`, wallet login/cloud saving available, and trading blocked. Verify actual signature login, cookie/session persistence, owner isolation and agent save/edit/reload on the hosted version. Confirm Workers Free CPU/runtime limits under real signature verification; a local pass does not establish deployed quota behavior.

If DB or APP_ORIGIN is absent, the existing deployment stays explicitly in studio-preview mode. With a binding but an unavailable database, API requests return an error rather than silently falling back to local/fake authentication. Rollback should preserve D1 data and deploy the prior Worker version; never delete the database to undo a code rollout.

## What this does not enable

Connecting an existing browser wallet is different from deploying a restricted trading wallet. This adapter does not create contracts, supply a fake wallet address, fund an account, sign transactions, run an indexer, or claim that an agent is actively trading. Its schema prohibits a populated agent-wallet field and an active trading state. Activation/transaction preview endpoints return explicit readiness blockers.

Live execution still requires independently reviewed/deployed AgentWalletFactory, executor and quoter contracts; verified PONS/RPC identities; production execution infrastructure; an isolated operator signer; testnet verification; and concrete owner-approved funding/permissions. See [activation](activation.md). Removing the studio-preview message alone would not satisfy those requirements.
