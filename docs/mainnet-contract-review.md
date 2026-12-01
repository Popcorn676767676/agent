# Mainnet preparation review — 19 October 2026

This is an implementation review by the coding assistant, not an independent security audit. No audit certificate or public-testnet pass is claimed. Deployment preparation does not enable real-fund signing, fund a wallet, approve a market or activate an agent.

## Reviewed boundaries

- `AgentWallet.sol`: owner-only policy, market, pause, revocation and withdrawal operations; withdrawals require pause and pay only the immutable owner. Operator execution is restricted to `trade`, pinned factory/executor identities, supported native-ETH launches, exact configuration and nonce, bounded deadline, expiry, spending/rate/reserve/holdings limits and market price floors. Reentrancy guard covers trades and withdrawals. ERC-20 allowances are cleared after sells. No arbitrary `execute` or operator withdrawal exists.
- `AgentWalletFactory`: CREATE2 salt includes the caller, and the caller becomes the wallet owner. The infrastructure factory itself has no custodial funding purpose. Its constructor does not validate all dependencies; the deployment page and subsequent runtime/immutable checks must do so before use.
- `PonsV4Executor.sol`: immutable factory/manager/hook; manager/hook code hashes pinned; callback requires the pinned manager and active swap; currencies, launch phase, input/output signs and slippage bound checked. Refunds and outputs return to the calling wallet, never an arbitrary operator-provided recipient. Local fork checks confirm zero retained ETH/tokens after execution.
- `PonsV4Quoter.sol`: quote runs through the pinned manager callback and reverts the simulated swap; only the specific typed quote revert is decoded as a quote. No custody or transaction signing capability.
- Signer: exact durable intent, agent ownership/status/configuration and on-chain policy checks; exact call simulation; bounded gas/nonce; signing inside a short no-retry D1 transaction; signed bytes persisted before return; idempotency collision rejection. Only the private signer receives the operator key. Current cloud mode remains standby and the operator key is not provisioned.
- Owner deployment UI: fixed owner and chain; zero-value contract creation only; package integrity, calldata and predicted-address checks; upstream code hashes; fresh creation simulation/gas/nonce/balance checks; each predecessor must have matching runtime code at a block 12 confirmations behind the head. Pending requests are persisted before opening the wallet; ambiguous outcomes are not retried. Cross-tab wallet requests use Web Locks. User rejection is the only automatically cleared request outcome.

## Verification evidence

Exact Solidity source hashes and the fresh real-PONS Cancun fork lifecycle are recorded in `fork-cancun-result.json`. The owner package checks those hashes and rejects stale source evidence. It obtains the expected deployed runtime from read-only mainnet creation simulation, then hashes it for comparison after deployment. Tests exercise owner controls, lifecycle/accounting, D1 idempotency and concurrent pause, release policy and deployment orchestration. Individual run results are recorded in the launch handoff.

## Explicit limitations

The owner has requested the direct-mainnet route instead of public testnet. This does not reduce economic risk or turn self-tests into an audit. PONS v2's official audit disclosure remains unfinished at https://docs.ponsfamily.com/v2#audits (checked 18 October UTC / 19 October Minsk). Allowed trades can lose the whole allowed exposure even though the operator cannot withdraw directly. Price floors and small explicit budgets matter. Protocol faults, token economics, MEV, liquidity and provider integrity remain external risks.

The current full-history index is catching up and cannot authorize fresh trading yet. A single block beyond D1's supported atomic statement limit fails closed. OS vulnerability applicability review remains open; the previously recorded container scan is not an independent application audit. No production-safe claim is made. Infrastructure deployment alone does not imply activation readiness.

## Deployment scope

The three unsigned transactions create the executor, quoter and wallet factory. They transfer zero ETH, with network gas charged to the owner. They do not create a funded agent or grant trading permissions. Once confirmed, verify exact runtime hashes, getters and receipt identities before constructing the operational manifest. Keep trading off until owner-approved budgets/markets, funds, operator identity, current data and explicit activation are ready.
