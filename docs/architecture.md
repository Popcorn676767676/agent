# Architecture and trust model

## Components

The React application uses the authenticated Fastify API. The API owns configuration and lifecycle transitions; it never treats a client-supplied owner address as authorization. PostgreSQL stores every durable fact. PGlite is an embedded PostgreSQL development fallback with identical SQL schema, limited to a single application process. Production workers use PostgreSQL row locks and `SKIP LOCKED` claims.

The indexer reads the verified PONS factory, discovered launch curves/tokens, and PoolManager logs. It records block hashes, log identity `(transaction hash, log index)`, a confirmation-delayed checkpoint and Transfer events. Backfill is bounded in batches. A checkpoint hash mismatch triggers a common-ancestor search, orphan-data removal and market reconstruction. Confirmed fills in an orphaned block are marked `reorg_review`, and active agents stop. Accounting is deliberately not silently reconstructed from an uncertain history; reconcile balances and canonical receipts before owner resumption.

The scheduler operates outside the browser. Each active agent has one durable job lease with an owner and expiry. It verifies current permissions and service health, reads confirmed market data, evaluates the selected deterministic strategy and independent risk rules, quotes fresh state, simulates the exact wallet call, estimates gas, and records an immutable execution intent before requesting a signature. All operator transactions are serialized globally until confirmation or explicit review; this sacrifices throughput to avoid nonce overlap.

The signer accepts only registered `AgentWallet.trade` calls for active, owned, version-matching agents with persisted intents. It checks the live wallet owner/operator/configuration, contract identities, gas budget and RPC nonce, and simulates the call independently. Idempotency records are transactional and durable. Mounted secret material stays inside the signer process; the service has no arbitrary withdrawal or arbitrary-call endpoint and never broadcasts. Its database and token are security-sensitive. Prefer a reviewed HSM/KMS implementation behind the same narrow signing interface for production; the included mounted-secret implementation is not an HSM.

The worker verifies the serialized signature, chain, sender, destination, calldata, nonce, value and gas bounds. It persists signed bytes and their hash before sending. Timeout recovery queries the signer's existing request, never requests a second signature blindly. Recovery may broadcast exactly the same signed bytes while their agent/version/deadline remain valid. Unknown nonce replacement enters manual review. Receipt reconciliation uses contract events and actual token/quote amounts, including partial-fill refunds. It never books the requested amount as a successful fill without evidence.

## Wallet trust boundary

`AgentWallet` has an immutable owner, chain, PONS factory and v4 executor. It pins factory/executor runtime hashes. The owner alone may configure the operator and expiry, allow or revoke individual token markets, pause/unpause, revoke/replace the operator and withdraw to the owner address. There is no arbitrary destination in withdrawal. There is no generic `execute(target,data)` function.

An operator may call only the typed trade entry point. The wallet enforces an increasing nonce, configuration hash, transaction deadline, authorization expiry, pause state, owner-approved token allowlist, native quote, factory provenance, permitted phase, price floors, maximum token holdings, per-buy limit, UTC daily gross spending, lifetime gross spending, reserve floor and daily transaction count. Exact sell approvals are reset to zero after execution. Proceeds and curve refunds return to the wallet. A reentrancy guard covers trades and withdrawals. Constructor immutables make wallet runtime hashes owner-dependent; attachment proves the canonical creation event from a code-pinned wallet factory and verifies each immutable instead of reusing one impossible global wallet hash.

Owner approval of each token is intentional. Discovery alone does not grant permission to buy a newly launched token. Early Bird and Launch Rider skip markets that have not been explicitly allowlisted. Owner-approved min-buy/min-sell price bounds are separate from strategy parameters and must be reviewed per token. Lifetime spending is conservative: refunds still consume the gross permitted input; policy replacement does not erase spent counters.

The v4 executor constructs the pool key from the authoritative factory record and immutable hook/PoolManager. The caller cannot choose arbitrary calldata, a recipient or an unrelated pool. It settles actual returned deltas after hook fees, checks actual minimum output, returns unused inputs and routes output to its caller (the agent wallet in production). The quoter performs a swap inside `unlock` and reverts the swap with an encoded quote so no pool state or funds change.

## What the wallet cannot promise

Non-withdrawable operator access is not risk-free. An operator can select bad allowed trades, trade repeatedly up to the configured limits, or use owner-approved weak price bounds. MEV, protocol vulnerabilities, manipulated markets, stalled graduation and adverse prices can still destroy value. Backend-only rules such as momentum, holder retention, time exits, portfolio position count, cooldown, price-impact estimation and PnL-derived limits are **not** made trustless by the wallet. They are defense in depth, not on-chain guarantees.

The PnL loss gate conservatively combines today's realized losses with current aggregate unrealized loss from executable exit quotes; unavailable position valuation blocks new entries. It is not a precise equity-based daily drawdown metric. Existing-position exit triggers remain eligible independently of entry-only limits, subject to on-chain permissions, gas, fees and transaction-rate limits. Stops are attempts, not guaranteed fills or prices.

## Lifecycle

`draft` → `awaiting authorization` → `unfunded`/`paused` → `active`; failures enter `error`. Pausing scheduling leaves pending transactions and holdings intact. On-chain pause stops subsequent operator calls. Revocation removes operator permission. Selling a position and withdrawing proceeds are separate operations. Archived agents retain their records and wallet ownership.

Editing requires a non-active agent, an expected configuration version and no unresolved transaction. A new immutable configuration version is stored and returns the agent to awaiting authorization. Activation checks matching on-chain policy, ownership, operator, expiry, unpaused status, sufficient native funds and healthy execution/indexing services. No profile metadata reaches strategy logic. All public presets are uncalibrated engineering examples.

## Authentication and data

Sign-in text binds domain, URI, chain 4663, nonce, issued time and expiry. Single-use challenges are consumed atomically before signature verification. Sessions are hashed in storage and set as HTTP-only, SameSite=Strict cookies; HTTPS enables Secure. Mutations require the exact Origin and a session CSRF token. Responses are scoped to the authenticated owner. Names/descriptions render as escaped React text; only a finite curated avatar enum is accepted. There is no upload execution surface.

Configuration and transaction details are private. Public health exposes readiness reasons without signing material or private configurations. Signed transactions and signer requests are retained in private storage and must be included in access controls and encrypted backups. API logging redacts cookies/authorization and never logs signatures or private keys. No deployment key or secret is included in the repository.
