# Local catch-up acceleration, 23 October 2026

Not published. The existing public placeholder and owner gate are unchanged.

## Observed production rate

At 11:27:47 UTC the checkpoint was 94,024,706 with 1,880,886 blocks remaining. At 11:40:58 UTC it was 94,049,706 with 1,863,456 remaining. Across 791 seconds, indexing averaged 31.61 blocks/second and the chain grew by 9.57 blocks/second. Net catch-up was 22.04 blocks/second, suggesting roughly 23.5 hours remaining if that interval is representative. This is not a guaranteed completion time.

The public health endpoint still reported wallet setup ready, signer healthy and trading blocked by stale coverage. A read-only Cloudflare D1 query returned API 7403; public health supplied the current checkpoint. `wrangler whoami` still identified the expected account, so the API failure alone does not prove that credentials expired.

## Prepared change

Allow an explicitly configured 50 ms minimum RPC interval (default remains 125 ms). Cloudflare's optional `ENGINE_RPC_MIN_SPACING_MS=50` overrides only the engine's effective interval; the web and private signer retain 250 ms. Shared admission, deduplication, fairness, rate-limit cooldowns and read-only retries remain in force. History logs retain their additional 500 ms pacing, archive contract reads retain 2-second pacing, and public Pimlico keeps its independent 3.5-second admission. No changes to checkpoints, confirmations, readiness or trading permissions.

Cap header HTTP batches at three items to match [dRPC's documented public-node restriction](https://drpc.org/docs/howitworks/ratelimiting). The 50 ms interval permits at most about 20 engine RPC items/second before other pacing and network latency; actual capacity remains provider- and network-dependent.

## Local comparison

Both replays used the same isolated PGlite seed and production D1 batch-size constraints, block range 93,996,707–93,997,706, and the same free public endpoints. No live transactions or production database writes occurred.

| Interval | Duration | RPC reads | Result |
| --- | --- | --- | --- |
| 250 ms, current | 63,516 ms | 212 | Passed |
| 50 ms, proposed | 26,091 ms | 212 | Passed |

Both produced the same checkpoint hash and row counts: 190 chain blocks, 647 events, 376 transfers, 3,550 markets, zero samples. The coverage anchor was unchanged. Reports: `artifacts/free-index-speed-250.json` and `artifacts/free-index-speed-50.json`. The measured duration ratio is 2.434; this tests one old range, not the entire backlog or Cloudflare D1 commit latency. If that ratio transfers to production, net catch-up would suggest roughly 8 hours; allow 8–12 hours as an indicative range, not a promise. Re-measure deployed progress before making a reliable new ETA.

24 RPC/history/checkpoint tests and 14 hosting tests passed; both TypeScript configurations passed. Deployment requires explicit authorization under AGENTS.md. Preserve the currently deployed engine as the base image and patch only the interval validation and header batch limit, plus the engine-only environment override in the worker.
