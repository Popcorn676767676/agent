# Self-funded operation fees and expiry

The engine obtains buffered `maxFeePerGas` and `maxPriorityFeePerGas` from
`rundler_getUserOperationGasPrice`. Ordinary RPC estimates can have a zero tip
that does not meet the bundler's inclusion requirements. Missing, malformed or
zero-tip estimates fail closed; the owner's maximum gas cost remains enforced
before signing. No paymaster or platform-funded transaction is introduced.

Source: https://www.alchemy.com/docs/wallets/api-reference/bundler-api/bundler-api-endpoints/rundler-get-user-operation-gas-price

An expired signed operation is terminal only after a block with 12 confirmations
has a timestamp strictly later than the signed deadline and both EntryPoint and
wallet trade nonces are unchanged in that block. The block hash is checked again
after the nonce reads. Evidence is retained in `intent.expiryProof`. A missing
bundler receipt, an RPC failure, a consumed nonce or a changing block hash cannot
release the operation. Known receipts are handled by normal chain reconciliation.
Concurrent receipt updates and terminal transaction states are preserved.

While an operation is unresolved, the scheduler waits without creating another
signature or changing an active agent to Error. After readiness checks, the exact
legacy `Previous agent operation is unresolved` error can recover automatically
when the last operation has safely expired or confirmed and there are no remaining
pending operations. The agent version must match. Owner pauses, deletion, settings
changes and unrelated errors do not resume automatically.

Decisions created after a submission attempt say `pending`; they do not claim a
purchase occurred. Filled positions still require confirmed chain receipts and
attributable wallet events. Bundler errors retain numeric codes and reviewed
categories without copying provider URLs, keys, signatures or raw response data.

Local validation covers fee bounds, duplicate prevention, late receipts, RPC
failures, reorg checks, pause/version preservation and expiry races. An EVM test
verifies an expired operation cannot charge the account or consume its nonce,
and a fresh operation with the free nonce can execute only once. A read-only
Alchemy check verifies the affected wallet's unchanged nonces and simulates a
fresh quote using the owner's existing slippage and gas limits. No live operation
is signed or submitted by validation.

Deployment requires explicit approval. The scoped image built by
`artifacts/build-operation-repair.mjs` replaces only the engine bundle and excludes
the separately paused scan-refresh change. It requires no database migration or
wallet migration. A successful estimate does not prove future inclusion; inspect
the new operation receipt and actual position after deployment.
