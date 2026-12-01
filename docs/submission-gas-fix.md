# Submission and gas correction — 2026-10-19

Scope: execution plumbing only. No strategy changes, contract deployment, owner
policy changes or remote database writes.

## Evidence

- Latest agent `1079d219-c9e3-4339-84c1-f42dbd668857` is paused. Its last two
  operations expired with confirmed unchanged nonces; no inclusion was recorded.
- Historical errors were overwritten by expiry. The exact historical `-32602`
  message is unavailable. Do not claim this code proves underpricing or duplicate
  submission. Historical receipt queries returned null; the status extension is
  unsupported by this endpoint.
- Alchemy read-only estimates reproduce echoing of supplied nonzero gas limits.
  The old implementation added 20% and 100,000 validation gas twice.
- The old deadline was 60 seconds including preparation and signing. Earlier
  observations contain a validity-window rejection. This is not proof that it
  caused every initial submission failure.

## Changes

- Apply execution gas headroom once; request a fresh paid PVG estimate with PVG=0.
- Use a 240-second deadline, below the immutable wallet maximum of 300 seconds.
- Persist bundler acknowledgement and stop resending acknowledged operations.
  Recognize an exact already-known response as acknowledgement, never as a fill.
- Continue receipt lookup and confirmed nonce proof before releasing expired
  operations. Never manufacture a new signature or nonce to replace pending work.
- Preserve the submission error through expiry; retain safe revert selectors.

## Verification

43 focused tests cover gas estimation, acknowledgement, and expiry recovery.
Typecheck and production build passed. Read-only Alchemy validation of corrected
limits passed using transient account balance/unpause overrides; no live state
was changed and no transaction was sent. Evidence:
`artifacts/corrected-gas-verification.json`.

These checks do not prove mempool admission or a live purchase. Publication needs
explicit user approval. A future deployment must preserve the existing exclusion
of the separately paused scan-refresh change (see the Early Bird scoped builder).
