# Owner access for recording

Historical release: public studio access opened on 26 October 2026. See
[Public studio access](public-studio-access.md) for the current access policy.

Prepared locally on 23 October 2026, then deployed on the same day after the
owner explicitly requested publication. Studio access does not activate
trading, fund an agent or grant wallet spending permissions.

## Access

Open `/recording` (a trailing slash is also accepted). Sign in using the existing
launch-owner wallet, `0x669513beb2276E671780c6A6f75E3859915f0CaA`, on Robinhood
Chain 4663. The normal single-use wallet sign-in message is required. The route
does not contain a secret and does not itself grant access.

The owner receives the existing full studio, agent creation, saved agents and
transaction views. Refresh preserves the session and saved studio navigation.
Signing out, changing the selected wallet/network, or losing the server session
locks the studio. Session validity is rechecked on window focus and every 15
seconds; protected API requests enforce it immediately.

The public `/`, `/agentstudio`, `/myagents` and `/launch` routes retain their
early-access behavior, including when the owner is signed in. Other wallets may
submit an early-access application but cannot use studio APIs. Marking an
application approved does not grant access in this owner-only release.

Both the Node execution API and legacy D1 studio adapter enforce the same
owner restriction on authenticated studio requests. Existing non-owner sessions
are also blocked. Logout remains available to those sessions. Admin password
sessions do not grant wallet access. API responses are not cached.

## Local review

Run `npm run preview:owner` from the repository. It binds only to loopback:

- Owner entry: <http://127.0.0.1:5175/recording>
- Public placeholder: <http://127.0.0.1:5175/agentstudio>
- Local API: `127.0.0.1:3005`

This command uses `.data/owner-studio-preview`, a separate persistent local
database. It clears execution connection settings in its own process, disables
live trading, and does not start the indexer, worker or signer. Local drafts and
sessions are separate from production. Do not fund an agent for this local
access review. Stop with Ctrl+C; restart with the same command to retain drafts.

Recording a real mainnet trade requires verified execution services and the
owner's own funding, permissions and activation. Local checks do not establish
that a mainnet trade will open or close successfully.

## Verification

- TypeScript checks and local production build passed.
- 32 API/authentication/regression tests passed, including current owner-only
  policy tests for Node/PGlite and the legacy D1 adapter.
- 10 owner-policy cases passed with the execution API using local D1 storage.
- 10 existing local-EVM contract/lifecycle tests passed.
- 26 desktop/mobile browser scenarios passed: entry, owner sign-in UI,
  non-owner denial, server denial, refresh, sign-out, account/network changes,
  expiry, stale selected wallet, public routes and administrator regression.
- Desktop and mobile screenshots were inspected under `artifacts/owner-*.png`.

Browser wallet responses are explicit test fixtures, not real owner signatures.
API tests exercise real ephemeral-wallet signatures, reject owner impersonation,
and seed an unexpired owner session to test owner data access and draft creation
without using the owner's private key. General multi-owner API/contract tests
explicitly mock early access off; the owner-policy suites use the real policy.

No publication or mainnet transaction was performed during local preparation.

## Authorized publication

Published to <https://loopi.trade/recording> after the owner's explicit request
on 23 October 2026. Public early-access routes retain the placeholder.

- Worker version: `d3742847-db5d-46d3-8e04-f6a399a22273`.
- Web image: `sha256:ced38f6bf39e96b5e4e5794f607137add1da6bb5c0e2ac66aedc07709600a68f`.
- Previous Worker: `409dda09-9d0a-4576-9b83-67b6c9fe7a18`.
- Only the frontend and web API bundle were replaced in the runtime image.
  Dependencies, database files and configuration were inherited from the
  previously deployed immutable web image.
- Engine and signer image digests and container versions are unchanged.
  Engine revision, execution settings, secrets and database schema were preserved.
- Live verification matched the frontend bytes to the local build, checked
  database liveness and anonymous denial, signed in with an unfunded ephemeral
  test wallet, verified non-owner studio rejection, and revoked that session.
  No test agent or financial operation was created.
- Release configs, deployment log and verification evidence are in
  `artifacts/wrangler.owner-recording.execution.json`,
  `artifacts/owner-recording-deploy.log`, `artifacts/owner-recording-live.json`,
  and `artifacts/owner-before-containers.json` / `owner-after-containers.json`.

The live health endpoint reported blocked trading **before and after** this
release: RPC rate limiting, unsynchronized market coverage, and unhealthy signer,
indexer and worker. Opening owner access does not resolve these service issues.
The owner's actual wallet sign-in and a successful mainnet trade were not tested
on their behalf. No GitHub push was performed.
