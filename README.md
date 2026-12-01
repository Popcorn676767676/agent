# LOOPI — Personal algorithmic trading agents

**Public application:** [loopi.loopi-agent-studio.workers.dev](https://loopi.loopi-agent-studio.workers.dev). Cloudflare D1 now stores all application and execution state; Neon is disconnected. The old studio address redirects here. Wallet login, persistent settings and agent history work; trading contracts and live execution remain gated. See the current [launch handoff](docs/launch-handoff.md) for release evidence and limitations. `cloudflare:free:deploy` updates only the legacy handoff, not the main application.

An executable local application with a gated real-transaction execution path for the existing PONS v2 launchpad on Robinhood Chain. No launchpad, token issuance, natural-language trading parser, model SDK or inference service is included. Agent descriptions are metadata only.

**This is not a completed production launch. Live signing is disabled by default.** The actual PONS curve-to-v4 lifecycle passed on a local Cancun fork; no external transaction was sent. Public-testnet verification, independent security review, production deployment and owner authorization remain outstanding. See [test results](docs/test-results.md), [protocol evidence](docs/pons-verification.md), [fork findings](docs/fork-verification.md), and the [activation checklist](docs/activation.md).

## Run locally

Requires Node.js 24 and npm. From the repository:

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173`. The API listens on `127.0.0.1:3001`. A durable PGlite PostgreSQL database is created in `.data/postgres`; the indexer and worker loops run in the API process for this single-process development setup. No credentials are needed to inspect the studio. Wallet login requires a browser Ethereum wallet on chain **4663** and a sign-in signature; authentication grants no spending permissions.

Run only one development server for this directory. Frontend changes refresh automatically; restart the command for backend changes. The embedded database holds an exclusive process lock. After a forced shutdown, follow the lock recovery procedure in [operations](docs/operations.md); never start another process against the same data files.

The studio supports a local browser draft before authentication. Server-saved agents require verified wallet ownership. There are no seeded customers, trades, profits or production balances. Curated image avatars avoid arbitrary upload processing. The Test lab contains a clearly labeled synthetic decision fixture, not a historical backtest or trading simulator masquerading as live execution.

## Verify

```sh
npm run typecheck
npm test
npx vitest run --config vitest.d1.config.ts
npm run contracts:compile
npm run build
npx playwright install chromium
# With npm run dev running in another terminal:
npm run test:browser
npm run check:dependencies
```

`npm test` runs in-memory and filesystem PostgreSQL, actual local EVM contracts, strategy fixtures, authorization tests and worker recovery tests. The older Ganache network diagnostic is skipped by default. Use `npm run test:fork` for the successful Cancun-capable full lifecycle runner; see [fork verification](docs/fork-verification.md) for archive and reproducibility requirements. Browser tests use ephemeral test wallet signatures, never real financial signing. Dependency audit findings are disclosed in the test report; the full development tree is not advisory-free.

`npm run build` emits the web application in `dist/` and Node services in `dist-server/`. With `APP_ORIGIN=http://127.0.0.1:3001`, `node dist-server/main.mjs` serves the built app and API together. Keep the origin exactly aligned with the browser address; `localhost` and `127.0.0.1` are different origins.

## What is implemented

- Responsive LOOPI studio, five plan choices, structured configuration, complete review, avatar selection, draft saving, agent management and actual activity/receipt views.
- Wallet signature authentication with expiring single-use challenges, origin/chain/domain binding, HTTP-only sessions, CSRF checks, rate limiting, strict validation and resource ownership.
- Durable agents, configuration versions, jobs/leases, decisions, positions, transaction intents, receipts, fees, event checkpoints and signer idempotency records.
- PONS factory discovery, curve reads and integer quotes, recipient tax, partial fills/refunds, phase-aware routing, actual receipt reconciliation, transfer-cohort holder retention and confirmed v4 Swap activity indexing.
- Five deterministic strategies, conservative risk checks, exact-call simulation, restricted signer service, persisted signed transactions before broadcast, restart/timeout reconciliation and explicit uncertainty handling.
- Owner-controlled Solidity wallet, restricted curve calls, native-ETH v4 executor and revert-based v4 quoter. These contracts are **unreviewed and undeployed** by this implementation.
- Local/fork test fixtures and deployment/run, trust, strategy and activation documentation.

## Production services

Current execution preparation, hosting choices, owner inputs and remaining implementation work are recorded in [launch handoff](docs/launch-handoff.md). Run `npm run check:launch` for a read-only inventory; `--online` additionally probes configured services without signing or broadcasting.

The deployed application uses **Cloudflare Containers + a private Worker + D1**. `wrangler.jsonc` packages the web/API and prepared background engine with `DB_BACKEND=d1`; `wrangler.database.jsonc` binds the native `loopi-execution` D1 database. The private database Worker has no public route. Live signing and the background engine remain disabled. Workers Paid is active; continuous container usage is metered and is not guaranteed to fit its included allowance.

On Cloudflare, containers reach D1 through the private `DATABASE_SERVICE` binding and an encrypted service token. They receive no Neon connection string. PostgreSQL through `DATABASE_URL` and local PGlite remain available for legacy/local development and migration tools. Independent service entry points are:

```sh
node dist-server/main.mjs
node dist-server/indexer-main.mjs
node dist-server/worker-main.mjs
```

The restricted signing service is a separate security boundary and also supports private D1 storage. Its optional entry point is `node dist-server/signing-service.mjs`; initial provisioning is keyless. A reviewed key-provisioning/activation release is still required before real signing.

`compose.yaml` is the legacy local PostgreSQL integration stack with live execution forced off. Cloudflare production instead requires its private D1 connection and an exact HTTPS `APP_ORIGIN`. D1 transaction callbacks read before buffering mutations; the revision-checked atomic batch replaces PostgreSQL row locks. Amounts use decimal text and BigInt arithmetic. See the current handoff for operating constraints; older PostgreSQL deployment documents are historical alternatives.

## Documentation

- [Architecture and trust model](docs/architecture.md)
- [Strategy definitions and parameter reference](docs/strategies.md)
- [PONS scope and evidence](docs/pons-verification.md)
- [Operations, alerts and recovery](docs/operations.md)
- [Tests and limitations](docs/test-results.md)
- [Owner activation and security review](docs/activation.md)
- [Visual design decisions](docs/design.md)

Reference artwork was supplied by the user. Local fonts are bundled through Fontsource. Upstream ABI/source research snapshots preserve their original license headers in `config/abi`; they are evidence, not newly authored protocol contracts.
