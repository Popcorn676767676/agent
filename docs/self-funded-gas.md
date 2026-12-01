# Agent-funded gas

The v3 release described below was later found incompatible with canonical bundler validation. The locally prepared v4 replacement and its limits are documented in [self-funded-v4-review.md](self-funded-v4-review.md). Existing v3 withdrawals remain available; no existing wallet is upgraded in place.

Deployed to Cloudflare on 19 October 2026 after explicit owner approval. Web and engine Worker version: `9182df11-ed09-4f76-a0a8-463133eb78c0`; private signer version: `ebe8cb6c-6943-4b89-9ca2-76a8feb4f93b`. All three use runtime `sha256:61e5409d4d2d46bec7120f9f8b18ca46bfabde4eaa0d59bb10666aa4343b31b6`. The live API reports `ready`, `gasPayment: agent-deposit`, and `sharedReserveRequired: false`. Live API verification checked exact v3 creation bytecode without broadcasting a transaction. Existing v1/v2 wallets need owner withdrawal and a new v3 wallet; this release does not upgrade them in place.

Each new v3 agent pays network gas from its own ETH balance and its own EntryPoint deposit. The service operator signs an ERC-4337 operation but does not send an ETH transaction. No paymaster, shared gas pool, reimbursement from another agent, or operator top-up is used. A bundler broadcasts the operation and receives its fee through EntryPoint from that agent.

## Owner experience

The owner creates the v3 wallet, authorizes its limits and funds it. Trades then use the same deposit for trading and gas. Each operation has the owner-approved `maxGasWei` cap. Conservative daily and lifetime gas authorization budgets include failed operations and the maximum possible fee, so execution may stop before all remaining ETH is spent. Renewing the policy does not reset cumulative spending. Network fees are not free and insufficient agent funds prevent execution.

Initial creation and owner management transactions still require the owner's wallet confirmation and network gas. Trading signatures do not require the owner to be online. Permission expiry and owner changes still require renewed approval.

## Existing funds and withdrawal

Existing v1/v2 wallets are not upgradeable. Their addresses and funds remain attached to the original agents, and new shared-operator signing/broadcasting is disabled. Withdraw from the original wallet before funding a newly created v3 agent. Never overwrite an old wallet address or mark a migration completed based on a local flag.

For each original agent, connect its owner wallet on Robinhood Chain, open **Manage wallet**, and choose **Withdraw all ETH**. Confirm the wallet pause when requested, wait for confirmation, then confirm withdrawal. Funds return only to the owner. This does not sell or transfer tokens. Use **Withdraw a specific amount or token** with the token contract address and the amount in base units to return tokens separately. Owner transactions need ETH in the owner wallet; the service operator balance is irrelevant to withdrawal. There is no bulk withdrawal transaction across existing agents.

For v3, **Withdraw all ETH** returns both the contract balance and unused EntryPoint deposit, even when the contract balance is zero. Token balances are preserved until explicitly withdrawn. Pausing first prevents new execution.

## Release verification requirements

Implementation review and real-venue fork acceptance are now recorded in [self-funded-review.md](self-funded-review.md) and [fork-self-funded-result.json](fork-self-funded-result.json). EntryPoint code matched two RPC sources and is pinned in the deployed manifest. Alchemy estimation passed with transient test-venue overrides. Real mainnet inclusion remains an observation to verify when an owner starts a funded v3 agent; no live trade or owner transaction was sent as part of release verification.

- Review `SelfFundedAgentWallet.sol`, including gas authorization, expiry, replay, owner withdrawal and failed-operation accounting. Record an actual `selfFundedWalletReviewId` in the deployment manifest only after review; do not manufacture evidence.
- Bind `contracts.entryPoint` to v0.7 address `0x0000000071727De22E5E9d8BAf0edAc6f37da032` and its independently verified on-chain code hash. Normal manifest identity verification checks this contract too.
- Configure a chain-4663 ERC-4337 bundler in `AGENT_BUNDLER_URL` for web/engine. Keep credentials in encrypted secrets or mounted files, never in source. Verify supported EntryPoint, gas estimation, inclusion and receipt recovery against the provider. No sponsored Gas Manager policy is required.
- Run a fork/integration acceptance with the production venue and bundler validation rules before enabling v3 creation. Local Ganache tests use the official EntryPoint v0.7 artifact, not a mock EntryPoint; they are not production bundler acceptance or an audit.
- Obtain separate explicit permission for GitHub push and Cloudflare deployment. No remote settings, keys, contracts or funds are changed by this implementation.

## Alchemy endpoint verification, 19 October 2026

The locally supplied endpoint returns chain ID 4663, advertises EntryPoint v0.7, and returns deployed code at the pinned address. Read-only `eth_estimateUserOperationGas` probes passed with temporary state overrides for the v3 wallet and a **test venue**. No transaction was submitted, no real funds were used, and this does not prove real PONS execution or bundler inclusion. The credential is excluded from diagnostic output and reports.

Provider testing exposed two estimation issues: nonzero initial gas ceilings of one unit prevent the provider from searching, and provider simulation can zero `maxFeePerGas` while retaining the priority fee. Preparation now estimates from zero ceilings and verifies a bounded second estimate with actual fee parameters. Contract validation allows zero-cost simulation and performs accounting after checking a well-formed dummy signature, returning signature failure to EntryPoint. Real signing still rejects zero fees and invalid fee ordering. EntryPoint rejects invalid signatures and reverts their state changes. Validation headroom covers prefund/accounting differences; both estimates are checked against the owner's gas cap before signing.

After explicit user approval, AGENT_BUNDLER_URL was saved as an encrypted secret for the loopi Cloudflare Worker. Its presence was verified without reading the value. Subsequent implementation review, real-venue fork acceptance and deployment are recorded above.

Sources: [Robinhood Chain account abstraction and deployed EntryPoints](https://docs.robinhood.com/chain/account-abstraction/), [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337).

## Local verification, 19 October 2026

Final release run: 222 tests passed and one optional test skipped; TypeScript and production build passed. Twenty-two production browser scenarios passed on desktop/mobile; both dev-only preview scenarios passed on a fresh development server. An initial attempt to run those two development-only routes on the production server failed because production intentionally omits them. Live API verification passed after rollout, including authentication, access controls, v3 bytecode preview, rejection of unfunded activation, and cleanup of the ephemeral test agent. Rollout briefly returned HTTP 503 during container replacement, then recovered to HTTP 200 with no readiness blockers. No GitHub push was performed.

The full unit/integration run passed 214 tests with one skipped. Subsequent focused runs cover the final contract, signer, D1 recovery, shared bundle transaction hashes, wallet status and API changes. The official EntryPoint integration proves an agent pays actual gas while its signing account has zero ETH and another agent's funds stay unchanged. Owner withdrawal empties both the wallet's ETH and its EntryPoint deposit without selling its tokens. Build and TypeScript checks pass.

Twenty current desktop/mobile browser cases pass across launch, simple setup and withdrawal, including an account with zero wallet ETH but a nonzero gas deposit. An exploratory run of the older `wallet-setup.spec.ts` stopped after two timeouts: it still expects the previously removed **Wallet & permissions** interface and manual-token controls. That legacy test file was left unchanged; it is not counted as passing. No production bundler, mainnet transaction, push or deployment was performed.

