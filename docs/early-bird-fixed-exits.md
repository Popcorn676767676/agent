# Early Bird behavior

Local implementation requested on 2026-10-19. The mode name and all existing
mode descriptions are unchanged.

- Any indexed, supported native-ETH token with a fresh executable quote can
  enter, on either its curve or graduated pool. Launch age, minimum liquidity,
  activity, momentum, tax/fee and price-impact strategy filters do not apply.
- Full-position exit triggers are fixed at -5% and +10% from the confirmed
  purchase price. There is no holding-time or trailing exit for Early Bird.
- Triggers are evaluated by the worker against fresh market prices; these are
  not resting exchange orders or guaranteed execution prices.
- Gas remains in cost/PnL accounting, but is excluded from the Early Bird
  purchase-price reference. Other strategies retain their accounting behavior.
- Wallet authorization, balance/reserve, configured gas and slippage caps,
  position/rate/spending/loss limits and cooldown remain enforced. Unavailable
  markets and unconfirmed operations cannot bypass execution verification.
- Existing saved Early Bird configs use the fixed thresholds without changing
  their wallet config hashes. Their old exit/filter values are inactive, hidden
  from the Early Bird editor, and remain available when selecting another mode.
- Entry candidates use live reads rather than waiting for collector history.
  Only held positions need the fast watch lane for Early Bird; history-based
  strategies keep their own watch targets.

Validation: targeted strategy, discovery, collector, fill accounting, D1,
worker, recovery and settings tests; desktop/mobile review checks; production
build and TypeScript checks. All checks use local fixtures or a local browser.

Published with explicit user approval on 2026-10-19. Worker version:
`f650ac4a-fe7e-4d66-a81f-41a71095ca90`; release:
`early-bird-30c0b383a4cc40a5`. Public JavaScript exactly matches the checked
build. Web container version 47 and engine version 48 are running; health is
ready and the indexer has zero remaining blocks at 19:59 UTC. No agent settings,
wallet permissions, signer deployment or database schema were changed.
Milo `0f5951d3-300a-4360-bcb7-e9c690c9c990` was paused with zero confirmed fills.
The previously investigated bundler submission errors are a separate issue;
this behavior change is not evidence of a confirmed production fill.

The previously paused scan-refresh change remains excluded. Scoped release
build: `artifacts/build-early-bird-release.mjs`; deployment evidence:
`artifacts/early-bird-build.json`. The recorded v4 release is preserved.
