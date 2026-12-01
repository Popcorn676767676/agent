# Self-funded wallet implementation review — 19 October 2026

**Superseded for new execution.** Production v3 subsequently failed canonical bundler validation (RPC -32502 / forbidden SELFBALANCE). The original estimation and handleOps checks below were insufficient to establish inclusion. See [v4 correction and regression evidence](self-funded-v4-review.md). The fork result file has been refreshed for v4; this document retains the original v3 conclusions as incident history, not current release approval.

Review identifier: `sha256-2307a53a58b8ad0557e6d6fbd526beca24eeeced4dee9703db22edf7072b9f7e`.

This is an implementation review by the coding agent, supported by executable checks. It is not an independent security audit or evidence of a mainnet trade.

## Scope and conclusions

Reviewed `SelfFundedAgentWallet.sol`, its generated artifact, operation encoding, signer, durable execution/recovery, receipt attribution, owner withdrawal, API readiness, and Cloudflare environment propagation. The reviewed Solidity source hash is the identifier above. Existing PONS executor/quoter contracts are unchanged.

- Only the pinned EntryPoint may validate operations or call `trade`. There is no arbitrary execute method. Owner-only management and withdrawal cannot be authorized through a UserOperation. Signatures use the EntryPoint v0.7 operation hash (binding chain, sender, nonce, calldata and gas) and reject malleable ECDSA signatures.
- Validation restricts calls to the exact trade selector, current configuration and trade nonce, bounded deadline and policy expiry. EntryPoint nonce handling supplies replay protection even when a trade fails. Wallet trades separately enforce expiry, pause, venue code identities, approved spending limits, position count and slippage.
- Maximum gas cost is bounded per operation and conservatively committed against lifetime and daily limits before execution. Failed included operations therefore consume authorization budget. A fee-capped operation cannot fund another sender; prefund goes only to EntryPoint for the calling wallet. Balance checks preserve its reserve and buy amount.
- Bundler estimation uses dummy signatures and may zero maximum gas price internally while leaving priority fee populated. Validation performs the accounting path before returning signature failure. EntryPoint rolls back invalid-signature operations. The signing service rejects zero real fees, invalid fee ordering and gas above owner limits; bounded estimation headroom covers prefund/storage costs.
- The signer checks the registered intent, owner, operator, configuration, wallet version, EntryPoint and nonce; simulates execution and validation including the wallet's missing prefund with a verification gas ceiling; rechecks durable permission before committing the signature. No shared-gas raw transaction can be newly signed. D1 retries reuse one exact signature.
- Recovery uses the same operation hash/nonce/signature after ambiguous submission, keeps expired signed operations unresolved until receipt verification, and does not sign replacements automatically. Receipt attribution uses canonical confirmations, matching sender/nonce/hash and the operation's segment of bundle logs. Network gas is the EntryPoint event's actualGasCost, not the entire shared bundle fee.
- Owner withdrawal returns both wallet ETH and its EntryPoint deposit, including when the wallet ETH balance is zero. Token balances are not silently sold. Existing v1/v2 addresses and history remain available; those immutable contracts cannot be converted to v3, and new legacy execution is disabled.

## Evidence

- `docs/fork-self-funded-result.json`: successful local Cancun fork at Robinhood block 92165317 using real PONS contracts. Curve buy/sell, graduation, v4 buy/sell, exact protocol fees, pause/resume and complete owner withdrawal passed. The operation signer had zero ETH throughout; only a local test bundler submitted handleOps, reimbursed from the agent. No transaction was broadcast to Robinhood.
- `artifacts/bundler-estimation-check.json`: successful preliminary and fee-parameter estimates through the supplied Alchemy endpoint using transient test-venue state overrides. This verifies the provider estimation interface, not actual PONS inclusion.
- EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` runtime code matched Alchemy and the official public Robinhood RPC. Pinned code hash: `0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3b582fc58`.
- Unit/integration coverage includes zero-funded signer execution, isolation of another wallet, signature and replay rejection, gas caps, owner withdrawal, D1 signing races, recovery, bundled receipts and browser setup/withdrawal. Release validation counts are recorded separately after the final run.

## Operational limits

No existing funded wallet is replaced or automatically migrated. Owners create and fund v3 through their wallet. Owner creation/management transactions still require wallet confirmation and gas. Bundler outages, insufficient agent funds, exhausted policy limits or expiry stop execution. An ambiguous expired operation remains blocked for reconciliation; absence from a provider is not proof of non-inclusion. There is no gas sponsorship and no promise of free API infrastructure. Live inclusion is verified from canonical receipts when an owner explicitly starts a v3 agent; test success does not fabricate that observation.
