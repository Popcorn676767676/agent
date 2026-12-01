# Automatic token discovery

LOOPI scans indexed native-ETH PONS markets on Robinhood Chain (4663). The strategy evaluates eligible markets against the saved rules; discovery does not force an immediate purchase. Held positions are evaluated before entries. Entry checks rotate across markets, and Early Bird's age window excludes unsuitable new entries without excluding existing positions from exit checks. Missing history, stale quotes and failed simulations cannot authorize a trade.

## Owner setup

For an existing legacy wallet, choose **Create automatic version** in agent setup. This creates an idempotent draft with the same profile and strategy. The old wallet, permissions, funds and transaction history remain attached to the old agent. Pause its scheduling first. Funds are not migrated automatically.

1. Review **Create automatic wallet & approve limits**. The owner signs one contract-creation transaction that also authorizes the displayed seven-day policy. It deposits no trading capital.
2. Review and confirm funding to that new wallet. The page shows its confirmed balance and shortfall. The minimum is one order plus the configured protected reserve and gas allowance.
3. Click **Activate agent**. The server checks wallet ownership, matching policy, expiry, funding and service readiness. A matching strategy signal is still required.

No token address or per-token signature is required in automatic mode. The scope is verified native-ETH PONS markets, not arbitrary tokens on arbitrary chains. Rule changes require fresh authorization; renewal requires pausing the wallet. Pausing scheduling does not liquidate positions or revoke on-chain permissions.

## Contract and execution boundaries

`AutoAgentWallet` is separate from the immutable legacy `AgentWallet`. It pins the factory, executor and quoter with their code hashes. Only the configured operator can call its restricted trade function. Order size, daily and total expenditure, daily trade count, reserve, position count, expiry, nonce and configuration hash are enforced on-chain. The wallet raises an operator-supplied minimum to its fresh venue quote floor when necessary. This is slippage protection relative to the venue quote, not an independent price oracle or a profitability guarantee.

Only the owner can pause, revoke, update policy while paused, or withdraw while paused. Withdrawals go only to the owner. There is no generic execute or arbitrary routing function. The web and engine containers do not hold the signing key.

The API attaches a direct-deployment wallet only after a successful canonical receipt with 12 confirmations. It verifies the owner sender, zero value, exact constructor input bound to the agent and configuration, expiry and exact immutable-bearing runtime. Existing wallet attachments cannot be overwritten with another address.

Discovery may skip a failed market before submission. Once signing/submission begins, an error retains the existing reconciliation path; it never silently retries another order after an ambiguous broadcast.

## Evidence and limits

- Local EVM tests cover buying without a token allowlist, position limits, slot release on full exit, operator/nonce restrictions, budgets, reserve, pause, withdrawal and policy revocation.
- `fork-auto-wallet-result.json` records a successful isolated fork of Robinhood Chain: real curve buy/sell, partial fill/refund, graduation, v4 buy/sell and owner withdrawal. No external transaction was submitted.
- Mainnet read-only constructor simulation and gas estimation succeeded. No automatic wallet has been created or funded by the assistant.
- Browser tests use mock wallets, including contract creation with no `to`, explicit scope review, legacy conversion and confirmed-state recovery.

These checks are not an independent security audit. A funded live trade remains dependent on owner setup and a qualifying market signal.
