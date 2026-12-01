# Buy gas and unsigned quote rejection

Published 2026-10-19 UTC (2026-10-20 Minsk).

The failed buy at 20:48:50 UTC reverted with executor `Invalid()` at block 92909456. Increasing call gas did not fix the historical simulation; changing only the stale minimum output in a read-only diagnostic did. No slippage settings were changed. Subsequent signed buys were rejected by the bundler for gas efficiency.

Both purchases and sales now estimate paid wallet validation with the current EntryPoint deposit. The fixed first-use allowance is replaced by measured validation gas plus headroom, followed by paid bundler estimation and final validation. Owner gas limits remain enforced.

When the signer's pre-sign trade simulation fails, a serializable transaction locks the agent, checks that no durable signature exists and marks the signing intent rejected. The signing commit checks the same agent and intent, so delayed requests cannot sign a rejected intent. A committed signature wins over rejection. Transport ambiguity does not release an intent. The engine reads the durable status and retries with a new quote on the next scheduling cycle.

Validation: 10 gas estimation tests, 25 recovery tests, 13 bundler tests, 1 signer execution test and 2 unsigned rejection tests pass; TypeScript passes. Signer test verifies that a rejected key cannot be reused and a fresh intent can be signed. No database migration required.

Image: `a9472ddba14b2e38735a2f8872d3e2c8eeee7537273a8c63968e3aaa1e1a4989`.
Signer Worker: `c7d06eae-b5c1-4f7b-9c94-9609d759fd97`.
Web/engine Worker: `837b4451-16f4-42dd-83a0-f53bdc515cfb`.
Custom domain and origin: `https://loopi.trade`.
The published frontend is preserved; local navigation and paused scan-refresh changes are excluded.

Live verification is recorded in `artifacts/milo-buy-gas-observations.jsonl` and `artifacts/buy-gas-public.json`.

Milo resumed automatically. A new buy was prepared at 21:06:16 UTC, acknowledged at 21:06:20 and recorded confirmed at 21:06:28. Independent chain verification found a successful UserOperation event in transaction `0x7ab2a614457942d9259fd0c1d2b139b13d9fa8bef0464356d299bd035343e175`, block 92919759. Purchase amount: 168432169474339 wei. Actual gas: 11325225496200 wei. At 21:07 UTC production health reported ready with no blockers and index lag zero.
