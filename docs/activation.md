# Mainnet activation and owner actions

Current deployment path: [direct mainnet launch](mainnet-launch.md). The owner's 19 October 2026 request supersedes the original mandatory public-testnet gate. Public-testnet results remain false; the explicit direct-mainnet decision is recorded separately. No independent audit is claimed.

## Current preparation

- Cloudflare D1, private database service, web, background engine and private signer transport are deployed.
- Signing remains disabled. The operator key remains local and unfunded.
- Exact-source local Cancun fork verification passed on a fresh real-PONS snapshot; see [fork evidence](fork-cancun-result.json).
- [Implementation review](mainnet-contract-review.md) records trust boundaries and unresolved limitations. This is not an independent audit.
- Three zero-value deployment requests are prepared at `/launch`. They require separate owner wallet confirmations and 12-confirmation runtime checks between steps.
- The owner balance was zero when the current package was prepared. The page refreshes gas/balance checks before each signature.
- History ingestion is running but has not caught up. It cannot be presented as a fresh trading feed.

## After owner deployment

1. Verify all three transaction receipts, creator, nonces, creation calldata, canonical blocks and exact runtime hashes with `npx tsx scripts/verify-owner-launch.ts <executor-hash> <quoter-hash> <factory-hash>`.
2. Review the generated manifest and deploy the verified addresses to web/engine/signer. Do not manufacture deployment identities or test/audit evidence.
3. Provision the dedicated operator secret only to the private signer and verify its public identity. Owner keys never enter the service.
4. Let the owner create the agent wallet, approve an expiring policy, exact markets, price bounds, spending limits and funding. These are separate wallet transactions, not consequences of an infrastructure deployment.
5. Require fresh indexed data, healthy signer/worker, successful exact-call simulation and explicit owner activation before any trade.
6. Reconcile the first receipt, actual fills, fees and balances; inspect pause, revoke and owner withdrawal paths before widening exposure.

## Remaining limits

PONS v2 still discloses unfinished audits. Allowed trades can lose allowed capital. RPC availability and provider integrity remain external dependencies. A single block beyond the supported atomic D1 size fails closed. OS vulnerability applicability review and external alerting remain open; Telegram was postponed by the owner. A deployment package or passing test suite is not a production-safety guarantee.

Funding, pause, revocation, position closure and withdrawal are distinct. Pausing/revoking does not sell positions or reverse losses. Operator gas and agent trading capital are separate. Do not fund executor, quoter or wallet-factory addresses.
