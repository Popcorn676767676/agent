# LOOPI direct-mainnet launch

## Bounded gas margin — 19 October 2026

Intent `09e6ed35-463c-4fdd-a484-7922a6b2640a` failed signer validation. Read-only
historical replay passed at block 92588990 but failed at 92589000 with `out of
gas: not enough gas for reentrancy sentry`. The engine supplied the exact gas
estimate with no allowance for intervening state changes. Both historical calls
pass with a 20% margin. Execution now rounds up that margin, capped at
`maxGasWei / maxFeePerGas`; an estimate above the existing budget is still rejected.
Neither gas-price caps nor user configuration are increased.

Signer simulation rejection has a distinct safe reason. Its unsigned durable
intent remains locked until recovery verifies no saved signature and expires it.
Only then can normal checked service recovery resume fresh market evaluation.
Policy violations and unclassified signing failures retain manual-review behavior.
Tests cover rounding/capping, rejection without signing and recovery safety.
TypeScript, 23 targeted tests and container build passed.
Runtime: `sha256:24b2c24f2de8d081ab9018efeb5ffd2e9982eafa3810f81c8fff0306e785166a`.
Signer release: `848932de-3a4f-4576-b260-178fa92fa450`; application release:
`2c0db780-f010-489b-9f0e-03ae154f3744`. The old unsigned intent expired without
a signature. Its specific legacy error was restored to the recoverable marker
only after checking expiry, absent signature and no unresolved transactions.
At 11:50:53 UTC public health was ready, Milo active with no error and new
momentum checks were recorded. Version-6 configuration matched the saved
snapshot byte for byte. No diagnostic transaction was signed or broadcast.

## Scan completion race — 19 October 2026

A finishing worker scan could clear `error` after the indexer had suspended an
agent, leaving `status=error,error=NULL`. This erased the marker required by
automatic recovery. Scan completion now updates only the same active version;
the failure handler also respects status/version changes received in flight.
The regression test interleaves suspension and completion, verifies subsequent
recovery, and checks preservation of owner pause and configuration changes.
Twenty targeted tests, TypeScript and container build passed.

Runtime: `sha256:a17dd35490cce14bed639036130e20c3987c37d9d2c7cd90470affdd31695f42`.
No strategy configuration, permissions or thresholds changed.
Worker release: `ec36cc09-5fa4-4b81-b4e0-95f6a5e49fd0`.
After verifying healthy services, no open positions and no unresolved operator
transactions, the specific version-6 `error,NULL` row was conditionally restored
to the temporary-outage marker. Normal recovery returned Milo to `active`; a
fresh scan completed at 11:41:26 UTC. Configuration and version were unchanged.

## Automatic service recovery — 19 October 2026

Temporary transport/rate-limit/D1 revision failures now use a recoverable outage
marker instead of a permanent manual error. On each worker cycle, receipts and
uncertain requests are reconciled first. Recovery requires verified contracts,
fresh contiguous coverage, a healthy indexer and authenticated signer, and no
unresolved operator transactions. The worker excludes only its own old heartbeat
from its readiness check, preventing a circular recovery block. Owner pauses,
reverted transactions, reorg/nonce review and non-transient failures stay stopped.
Legacy indexer-outage errors are eligible for this same checked recovery.

Held markets remain ahead of new-entry candidates, and their unchanged exit rules
are evaluated against fresh data after recovery. No stop-loss, slippage, liquidity,
budget or other strategy limit changed. Stops cannot execute while required chain
data or transaction submission is unavailable; this removes the permanent stop
after service recovery, not that underlying availability constraint.

Runtime: `sha256:4908cd5f8e7c9085ce0906b57170b7efc2a033535735c8c281d1e3a68e83800f`.
Worker: `e8a909af-2eb8-4c89-8ad8-1bebf2a0629a`.
Validation: TypeScript, container build and 66 targeted tests passed, including
D1 suspension/recovery, pending-request blocking, owner pause preservation and
fresh-data stop evaluation. Signer deployment is unchanged.

Production verification: after the container restart, Milo automatically recovered
from its legacy indexer error. A subsequent index catch-up temporarily suspended
it again, then it recovered without an API activation or manual database update.
At 11:14:26 UTC the held-token decision was `hold / Position remains within exit
rules`; public health was `ready` and agent status `active` with no error. Saved
configuration and version match the pre-deployment snapshot byte for byte.

## Signer recovery — 19 October 2026

The private route now accepts URL-encoded idempotency keys (the engine encodes
colons). Previously these recovery requests returned 404, leaving an unsigned
request in `signing` indefinitely. Recovery retires an expired unsigned intent
only after an authenticated signer response and an atomic database check that no
saved signature exists. The signer checks the deadline and current intent before
committing. Signed requests still follow exact-byte recovery, never replacement.

Definite D1 revision conflicts revalidate the current policy using cached signed
bytes; the signing callback runs at most once per request. Unknown commit outcomes
are not retried. New execution attempts have distinct IDs even when an unsigned
attempt did not consume the wallet nonce. Safe, enumerated rejection diagnostics
are stored without RPC URLs, raw signatures or secrets.

Runtime: `sha256:39f677a70fa3adf376428910db94c552ac794adbfbcf42954b6d4d88b8b52557`.
Signer Worker: `a5bd9274-a2ba-4faa-ad00-b895a3ddaa93`.
Application Worker: `960ee881-7547-4593-87e4-8e36695a7934`.
No strategy limits or on-chain permissions changed. This release does not
automatically activate an errored agent or submit a diagnostic trade.

Production verification at 11:05 UTC: the original request was automatically
retired as `expired` without a saved signature or transaction hash; operator
latest/pending nonces were both zero. The obsolete unresolved-error state was
cleared to `paused` conditionally after recovery. Public health returned `ready`
with no blockers, healthy signer/worker/indexer and 20/20 watch observations.
Forty-five targeted tests and TypeScript checks passed. The original signing
failure had only a generic error response, so its exact RPC/policy cause could
not be recovered retrospectively; new rejections now retain safe diagnostics.
No successful live trade is claimed by this verification.

## Independent market history — 19 October 2026

The execution engine now observes markets independently of order scheduling, with
separate watch and discovery lanes. Near-head index batches publish checkpoints
more often, while adaptive catch-up retains contiguous coverage after restarts.
See [market history](market-history.md) for integrity checks and operating details.

Published runtime: `sha256:3dcd9fc60d6d11193ec3ff8e436f014fef0d262258f2fe60dfe3cd42a4991661`.
Worker version: `154a966d-4c86-4e70-98c3-88939e83281e`.
At **10:51:46 UTC**, the 20 markets above the owner's unchanged liquidity floor had
11–12 real observations each in the last five minutes. Fourteen snapshots passed
the existing complete-history/freshness checks; six were 38 seconds old and were
correctly rejected by the unchanged 30-second freshness limit. Execution refreshes
and records its own canonical state before evaluating a candidate, independently
of the background snapshot. The read-only Trend Rider check found three signals,
ten activity rejections and one momentum rejection among the fresh snapshots.
This diagnostic does not substitute for recipient-specific fees, simulation,
wallet policy, account limits or signer checks before execution.

Sustained validation exposed RPC rate limits alongside identity-verification
failures. The final runtime adds a shared observation queue with request starts
spaced at least 100 ms apart, shared rate-limit cooldown and bounded retries.
Four watch readers overlap response latency within that unchanged request limit.
Index log requests group 200 verified addresses/pool IDs instead of 50; an actual
200-address query returned the same 18 canonical events as four 50-address
queries. A D1 regression checks coverage across 202 pools and 404 addresses.
Execution preserves its own fresh canonical observation through the same
conditional insert, without duplicating already-counted events.
The execution and signer clients remain outside that queue. RPC failures continue
to block execution; no freshness or identity check was relaxed. Seven successive
post-warmup API checks from **10:47:33 to 10:52:11 UTC** returned `ready` with no
blockers. The confirmed checkpoint delay was measured at seven seconds after
the grouped-log change. Agent configuration, version
and wallet were compared byte-for-byte before/after and remained unchanged. The
current agent was paused before and after deployment; no real orders were sent and
there were no recorded transactions or positions at verification.

Validation: final general suite **181 passed, one optional skipped**; affected D1
execution/indexer/readiness/signer suite **19 passed**; collector/index/transport
checks **15 passed**; type checks and Linux production build passed.

## Funding feedback — 19 October 2026

The owner's new automatic Trend Rider wallet `0x4dfdf78852efcf21b12dd58bbddfcbee2a21c6b8` was verified at confirmed block 92515441: discovery and the matching policy are enabled, the wallet is unpaused and its balance is 0.00002 ETH. Its configured order is 0.00001 ETH, budget 0.02 ETH, reserve 50% (0.01 ETH) and gas allowance 0.0001 ETH. Required balance is therefore 0.01011 ETH; the observed shortfall is 0.01009 ETH. Lowering order size alone does not change the budget-based reserve.

Setup now explains this calculation beside funding and activation, and offers an explicit button to fill the current shortfall without sending funds. Existing authorization, budgets and on-chain limits are unchanged. Type checking, Linux build and all 14 desktop/mobile setup regressions passed, including the exact small-deposit scenario and zero wallet requests when filling the amount. Runtime `sha256:2c9945f221dcdb1d14aae21ae9a6d85913e09151bbff5099a22c39c49d409695`; Worker `3c22c230-26a5-4052-9bf6-403182946845`; bundle `index-yrpL6c3h.js`.

## Automatic token discovery — 19 October 2026

The current setup flow is documented in [automatic discovery](automatic-discovery.md). New automatic wallets authorize strategy-based selection across verified native-ETH PONS markets without individual token permissions. Existing legacy agents can create an automatic version with the same settings; old wallets and funds are preserved. The owner confirms creation with the displayed seven-day limits, separately funds the new wallet, then activates the agent. Earlier sections below record historical releases and their manual-token setup instructions.

The new contract passed local EVM limits tests and a real-chain local fork lifecycle, including curve and v4 buy/sell, partial-fill refund, graduation and owner withdrawal. Mainnet deployment simulation succeeded without broadcasting a transaction. See [fork evidence](fork-auto-wallet-result.json). A funded live trade is not claimed by this release.

Release: runtime `sha256:ba6f46e45026a2e7c6bf5d9bae96133bf72a8fa17a1358f46f2aa9fc7620f660`, Worker `fb77e32c-1657-4291-b91f-7369179ddb78`, browser bundle `index-iBGkfVlY.js`. Full tests: 173 passed and one optional test skipped; affected D1 API/worker/signer tests: 16 passed; desktop/mobile wallet setup: 12 passed. Type checks and Linux production build passed. At confirmed block 92507787 the owner's legacy wallet was paused with zero ETH; current configuration requires 0.0111 ETH for one order, reserve and gas allowance. This is a status observation, not an instruction to transfer funds to that legacy wallet.

Published verification completed at 2026-10-19 09:25:42 UTC (12:25 Minsk): all 14 API checks and all 12 desktop/mobile setup checks passed against the deployed release. Following the container rollout, health returned `ready` with no blockers, fresh signer/worker/indexer observations and zero remaining index blocks at block 92507846. Browser wallets were mocked and the API check used an ephemeral unfunded login; no financial transaction was sent.

## Wallet setup feedback fix — 19 October 2026

The owner's agent wallet `0x67e5d3d23E9ff84EcbF5017ca3fB43A84eC1cebF` was independently read at confirmed block 92154798: the spending policy matches its current settings and expected operator, the wallet is unpaused, and its trading balance is zero. The operator reserve was 0.0001 ETH at inspection. The previous page did not reflect completed policy/unpause steps and placed transaction messages behind the modal. Retrying policy or token changes on an unpaused wallet fails under the existing contract.

The setup modal now reads canonical state at 12 confirmations, shows completed steps, balance and funding shortfall, explains the pause requirement and empty token input, and displays errors and progress inside the dialog. All returned owner transaction hashes are persisted for read-only confirmation recovery after reload; confirmation failures do not automatically resend. No owner transaction was sent by the assistant.

For the current configuration, one full order plus protected reserve and gas allowance needs 0.0111 ETH in the agent wallet. Token permission is still an explicit owner choice, and activation does not guarantee a qualifying strategy signal. The setup status checks token permission only for the entered address; it does not claim to enumerate every mapping entry. Activation reports specific permission, pause and funding failures.

Release image: `sha256:08a60ddc0a099d5a372b8bb26cf4fa90cf1320e36d6a32d39203dc2e1521c7bb`. Worker: `be751d66-f548-4a2a-872f-009ac5f77a06`. Tests: 159 passed / 1 optional skipped; D1 API 7 passed; wallet setup browser regressions 8 passed across desktop and mobile; type checking and Linux build passed. These browser checks use mocked wallets and never submit financial transactions. Global notifications also clear the submitted/pending state after confirmation, including after closing the dialog.

## Live infrastructure — 19 October 2026

The owner approved provisioning the dedicated operator after the explicit signing-key question. The isolated `loopi-signer` now holds that key and reports chain 4663, operator `0xC4f60FcE1a6DC693f7cf7fBb0193831B756303D1` and `signingEnabled: true`. This is not the owner's personal key. The web and execution containers do not receive it. Private signer Worker version: `c354634c-c252-48f9-9119-952aeba50a27`.

The main deployment uses `EXECUTION_MODE=live`, `BACKGROUND_ENABLED=true`, `ENGINE_PREFLIGHT=false` and `MARKET_DATA_MODE=live-window`, with D1 and private database/signer bindings. Runtime image: `sha256:83fff3f6d8639f5e81a2db6be57a498710b562ee055acc8b7227e347466ea6f0`. Main Worker version: `2777d481-9edc-431d-98c6-af2b28787e27`. Root Wrangler templates intentionally default to standby; preserve the reviewed production settings when preparing subsequent releases. Never copy secrets into a release config.

The new D1 migration `cloudflare/d1-execution/0002_live_markets.sql` is additive. Live coverage begins at a fixed, recorded canonical block, resumes that checkpoint after outages, and cannot advance on a failed commit. The existing archival tables remain intact. At initial verification the live index reached block 92133088 with zero blocks remaining; signer, worker and indexer all had fresh healthy observations. The earlier archival backlog is **not** reported as complete.

This changes history availability: new launches are observed from birth; older owner-selected tokens can be verified through their canonical factory receipt and observed from now on. Explorer metadata is only an optional hint; unavailable explorer requests fall back to a bounded RPC search for the token's birth block. Missing factory events, unconfirmed or noncanonical receipts fail closed. Older tokens without complete holder-transfer history are unavailable to Dip Hunter; history-based strategies also require their observation window. No missing history, progress change or first-sample volume is invented.

Deployment configuration is checked against the actual private engine health response. A process with an old revision, trading mode or market-data mode is restarted. Startup is checked by readiness probes; scheduler alarms recover stopped containers. No indefinitely pending `monitor()` call is left to pin the previous Worker during deployment drain.

Live indexing uses the existing history endpoint for paced wide-range log reads and the configured execution RPC for state and batched block headers. Header batches contain at most ten requests, wait 500 ms, and fall back to individual reads if the gateway omits a response. Only read methods are accepted. On real market/checkpoint data in an isolated local D1, a complete 1,000-block batch passed in 23.5 seconds. Public-RPC-only header batching and configured-RPC-only ten-block log scanning hit provider limits; neither is the deployed transport.

### Owner actions still required

1. On `/launch`, use **Network-fee reserve** to choose and review a native-ETH transfer to the displayed dedicated operator, then confirm it in the service-owner wallet. The live gas estimate is informational; no amount is selected or sent automatically. This reserve is separate from trading capital. It was **0 wei** at verification.
2. In the studio, connect the owner wallet and save the reviewed agent configuration.
3. Open **Wallet & permissions**: create the agent wallet; approve the expiring spending policy; select and verify each permitted token and its price/quantity limits; fund the agent wallet; unpause it. Each transaction is previewed and confirmed by the owner.
4. Explicitly click **Activate**. The server rechecks ownership, matching configuration, permissions, funding, operator gas and infrastructure readiness. A qualifying signal is still required before an order opens.

There were no active agents or execution transactions before this rollout. No assistant operation submitted a financial transaction or changed owner permissions. A funded mainnet trade has therefore **not** been demonstrated. Fork/local-EVM lifecycle tests are not an independent security audit.

### Validation

Final published verification on runtime `83fff3f6…` passed all 14 API checks at **2026-10-18 23:06:07 UTC**; desktop and mobile pages passed at 23:06:16 UTC. Follow-up health at 23:06:28 UTC reported fresh healthy signer, worker and indexer, with confirmed coverage at block **92146217** and zero remaining blocks. The only infrastructure blocker was the empty operator fee reserve. No owner agent was activated and no real transaction was submitted. Source release: `29f468b` on `codex/cloudflare-d1`.

- Full general suite: 148 passed, one optional test skipped.
- Full D1 suite: 55 passed. The subsequent RPC-discovery change passed both affected discovery tests, including missing-event rejection and explorer failure.
- Type checks and Linux production builds passed.
- Five transport tests passed after the live RPC change, covering batching, fallback, endpoint routing, rate-limit backoff and refusal of signing/broadcast methods; live-coverage tests also passed.
- Four browser launch-flow checks passed on desktop/mobile with mock wallets, including explicit fee-reserve review, exact recipient/amount and duplicate-request prevention.
- Published desktop/mobile launch pages passed with no wallet connected and zero transactions submitted.
- Published API passed 14 checks at 2026-10-18 22:45:05 UTC: live services, wallet-message login, session persistence, replay/CSRF/ownership protection, versioned saves, archive/logout and refusal to activate an unfunded agent.
- Published token discovery returned HTTP 200 with a verified canonical launch and explicitly incomplete older holder history; no token permission or trade was submitted.

## Earlier connected deployment — 19 October 2026

The following records describe the previous standby release and are superseded by the live-infrastructure section above.

All three owner deployments were independently checked against the unsigned bundle: sender, nonce, value, creation calldata, successful canonical receipt, 12 confirmations and exact runtime bytecode. Deployment transactions:

- Executor `0xaa5e42282C4bD32cCAEB60b265EbCBd9f17D7842`: `0x81b22560ce52fc15e7bb8869638e4080c5a61c7a1a160808c31afad1fe77ca8e`.
- Quoter `0xa44b971d2752416af394ca7d57D1336CEE41F55C`: `0x0aa85215995547dc5a693a682bd302e446c69423f3c616f1d460ff37cd210249`.
- Wallet factory `0x1EF1Ae8341143895832BcBA6a656590c94cF64D1`: `0xc397a0ed2d6b64c690936101be9e8d5e33d26cf513f71a930de2f18b73f05808`.

The verified manifest is installed in the main Worker. Public health independently reported `walletSetupReady: true` with no wallet blockers. There were no saved agents belonging to the launch owner and no pending execution transactions at inspection. A browser-only draft is not a server-side agent.

Published main Worker version: `5fc6fd1b-a38e-4ab9-af2a-d2515fa69801`. Runtime: `sha256:062c8c5b0eefa63e7fb7548f068dc85de414547f9f081fc29b81625ce3b3ff2c`.

This release batches historical D1 inserts under 100 bindings per statement and 400 statements per atomic commit; it preserves event/hash checks, transfers, discovery, rollback and checkpoint atomicity. It does not skip history or mark an incomplete index healthy. Dense-block and oversized-block tests passed; the full D1 suite passed 51 tests. The UI now automatically waits for canonical owner transaction confirmations and attaches a created agent wallet without copying a hash. Three confirmation tests and desktop/mobile D1 browser tests passed, as did type checking and production builds.

Execution remains **standby**. The dedicated operator key has **not** been uploaded: automatic approval review rejected the upload because earlier permission covered D1/RPC/service tokens, not a signing key. The owner requested an explanation rather than granting that additional permission. Do not interpret that response as consent. Continue only after explicit approval for the private `loopi-signer` credential.

Remaining blockers: private signer provisioning; substantial historical indexing backlog (about 64 million blocks at inspection); owner-reviewed agent configuration, wallet policy/market permissions, funding and explicit activation. Three verified infrastructure contracts are not equivalent to a trading-ready agent. The assistant has not submitted a financial transaction or changed an owner's on-chain permissions.

## Owner decision

On 19 October 2026 (Europe/Minsk), the owner requested preparation for mainnet after discussing omission of the public PONS testnet: “подготовь всё для запуска в основной сети и скажи, когда и что мне подтвердить в кошельке”. This supersedes the original public-testnet requirement. `testnetTestsPassed` stays false. `mainnetDirectApproval` records this decision; it is not a test result, independent audit, wallet signature or authority for the assistant to broadcast financial transactions.

Owner: `0x669513beb2276E671780c6A6f75E3859915f0CaA`.
Network: Robinhood Chain mainnet, chain ID 4663 (`0x1237`).
Page: https://loopi.loopi-agent-studio.workers.dev/launch.

## What to confirm first

Connect the named owner wallet, allow the network switch if needed, and inspect the mainnet disclosure. Connecting does not sign a transaction. The three contract-creation transactions are individually previewed and signed:

1. `PonsV4Executor`: restricted execution adapter.
2. `PonsV4Quoter`: executable-price simulation.
3. `AgentWalletFactory`: creates owner-controlled agent wallets later.

Each request has value 0 ETH and no existing recipient (`to` is absent for contract creation). Only network gas is paid. The page verifies the previous deployment's runtime at 12 confirmations before allowing the next. It checks the owner nonce again before signing. Sending an unrelated transaction from this owner during setup invalidates future predictions; request a newly prepared package rather than editing addresses manually.

The package expires after 24 hours. It contains public unsigned calldata, not keys. Actual fee estimates are refreshed before each signature. ETH must be on Robinhood Chain; an Ethereum mainnet ETH balance does not pay Robinhood Chain gas. Do not transfer funds to the three infrastructure contract addresses.

If the wallet call times out, inspect wallet activity and refresh. A persisted ambiguous request is intentionally not resent. If a deployment reverts or a nonce is consumed by another transaction, stop and reconcile; the old package must not be continued blindly.

## After deployment

Return the confirmed deployment hashes or report that all three cards show verified. The assistant can then independently check receipts, actual bytecode and immutable getters, and build the deployment manifest. No funded signing is enabled by this preparation.

The next wallet approvals are separate: create the agent wallet; set an expiring operator policy and spending limits; allow exact markets and price floors; fund the agent wallet; unpause it; explicitly activate the agent. These parameters must come from the owner's reviewed agent configuration, not invented default economic permissions. The signer must have a dedicated gas balance, fresh verified market data and a matching restricted operator identity.

Current implementation review: [mainnet contract review](mainnet-contract-review.md). Historical rollout/test evidence: [execution release](execution-release.md). Public-testnet contact is no longer a prerequisite.

## Preparation release evidence

Published on 19 October 2026 (Minsk). Main Worker version `68d7f762-637c-4859-aa48-3b559a2bb0a4`; private signer version `385737d8-8252-4d21-a2ea-955b837a7304`. Immutable runtime: `sha256:01d1fbdaf3e5805537e8ec79f6b50476efcc37ca5fc727eece950d17ec96565a`. Both remain in standby.

- Full suite: 140 passed, 1 optional test skipped; separate D1 suite: 50 passed.
- Type checks and Linux production build passed.
- Fresh real-PONS local fork: block 92097928, all lifecycle checks passed, no external transaction submitted.
- Browser deployment-flow tests: desktop and mobile passed with a disposable mock wallet; no real signing.
- Published page: desktop/mobile passed at 21:55:39 UTC on 18 October / 00:55:39 Minsk on 19 October. No wallet connected and zero transactions sent by the check.
- Package ID: `0x009d6176c09b8b97a119a74b66687b35417933f3cb1e7ea478bb8c3812b6d759`; expires 20 October 2026 at 00:50:09 Minsk.
- Preparation balance: 0 wei on Robinhood Chain. Buffered total deployment fee estimate: 152260330976000 wei (0.000152260330976 ETH). Fees are rechecked before each wallet request and this estimate is not a guaranteed future fee.

No infrastructure contract has been deployed by the assistant. Wallet setup, funding, runtime-manifest installation, operator provisioning and live activation still follow confirmed owner deployment. Historical ingestion has not yet reached the chain head and remains a live-trading blocker.

The final deployed API verification also passed all 14 checks at 21:55:52 UTC (wallet authentication, session persistence, CSRF, ownership isolation, versioned saves, archive/logout and blocked live activation).
