# Sale validation gas — 2026-10-19

The live sale `3a8cfe9c-9dfc-4432-8548-d609e15baeca` was rejected for gas
limit efficiency (RPC -32602), before admission. Its verificationGasLimit was
216,267. The fixed 100,000 gas allowance was still being added after the
zero-fee estimate, even after the initial buy had initialized accounting storage
and left an EntryPoint deposit.

For sales, preparation now measures validateUserOp with the actual packed fees,
gas limits, account storage and missing prefund. It uses eth_estimateGas with the
EntryPoint as caller and a dummy signature; no signature or live transaction is
created. The measured limit receives 20% headroom and retains intrinsic gas as
additional conservatism. The final operation is checked with eth_call at its
exact verification limit, after PVG recalculation. All owner gas caps remain.

Purchases and strategy thresholds are unchanged. Stop-loss and take-profit both
use this same sale preparation path. Pending operations are not replaced or
unlocked before existing confirmed expiry reconciliation.

## Evidence

- Actual preparation against the live RPC/bundler succeeded without broadcasting.
- Verification limit: 216,267 -> 102,492 gas.
- Isolated local fork at block 92898924 executed handleOps successfully with the
  corrected limits. All 50109485047948582281647 token base units were sold.
- Local fork operation gas cost: 5393931271472 wei; this is a simulation result,
  not a quote or a live charge.
- `artifacts/sale-fork-result.json` and `artifacts/corrected-sale-unsigned.json`
  record the checks. Only the local fork replaced the operator with an ephemeral
  test signer; the live wallet was unchanged.

Read-only estimation plus a local execution do not prove live bundler admission.
After explicit deployment approval, verify the live UserOperationEvent success
and application fill. Preserve the paused scan-refresh exclusion in the scoped
release builder. No contract, signer deployment or database migration is needed.
