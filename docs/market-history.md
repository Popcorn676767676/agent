# Independent market history

Market observation is independent of order scheduling. The engine runs a watch
lane for held positions and observed markets above an agent's configured liquidity
floor, plus a separate discovery lane for other supported native-ETH markets.
Paused, non-archived agents with a wallet retain public market observation; this
does not resume trading or change wallet permissions.

The watch lane has four readers; discovery has one reader and four targets per
pass. Both prioritize older observations, and failed discovery attempts rotate so
an unavailable token cannot monopolize discovery. Execution also records its fresh
state read for the actual agent wallet through the same conditional insert, so it
need not wait for the next background visit. Repeated reads do not duplicate events.

Both observation lanes share a read-only RPC queue with at least 100 ms between
request starts. RPC rate-limit responses apply a shared cooldown and bounded
retries. Slow responses do not serialize unrelated observations. Execution and
signing use their existing clients, outside this observation queue.

## Integrity and safety

- Observations use the confirmed index checkpoint and the existing strategy
  freshness limit. A stale checkpoint produces no new observations.
- Manifest verification, canonical block checks, contiguous event coverage and
  reorganization handling remain required.
- A conditional insert checks both canonical block identity and the preceding
  observation. Concurrent or repeated reads cannot duplicate market volume.
- The initial observation does not invent earlier activity. Subsequent volume
  comes only from indexed buy/sell or matching pool swap events in the lookback.
- Reads exclude observations newer than the state block being evaluated.
- Near-head indexing uses 200-block batches. Backlogs larger than two such
  batches use 1,000-block catch-up batches, preserving the saved coverage boundary
  and checkpoint. Live log reads remain serial, paced at 100 ms, with bounded
  rate-limit backoff; archival transport keeps its existing 250 ms pacing.
- Log queries group up to 200 verified addresses or pool IDs, reducing round trips
  without dropping filters or blocks. Existing result-size range splitting remains.
- No strategy thresholds, reserve, position limit, gas allowance, slippage,
  spending policy or signer authorization is changed by this release.

After an outage, first allow contiguous indexing to catch up, then allow a full
configured lookback window to accumulate. A healthy collector does not imply an
entry signal. Trend Rider still requires sufficient real trading volume, trade
count and momentum. Older markets without complete transfer coverage remain
unavailable to strategies requiring holder retention.

## Verification

`tests/market-collector.test.ts` uses the D1 backend to check a full five-minute
window, event counting, duplicate reads, canonical-block rejection, timestamp
alignment, unchanged strategy gates and discovery fairness.
`tests/live-markets.test.ts` covers contiguous adaptive catch-up. Transport tests
retain rate-limit backoff and the rejection of signing/broadcast methods.
`tests/market-rpc.test.ts` checks the shared observation rate, response concurrency,
cooldown, retry bounds and rejection of transaction submission.

Operational checks should inspect `market-watch`, `market-discovery` and `indexer`
heartbeats together with actual `live_market_samples` counts and timestamps.
Heartbeat read counts alone are not proof of a complete observation window.
