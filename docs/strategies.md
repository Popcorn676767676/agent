# Strategy and parameter reference

All monetary quantities are integer base units, represented as decimal strings in JSON and `bigint` in calculations. UI native amounts use ETH (18 decimals). A basis point is 1/100 of one percent. Strategy functions receive structured settings, market observations, account state and an optional position; they do not receive profile metadata.

## Shared behavior

Reject unknown factories, custom quote assets, unverified identities, missing/stale/future data, recovery, closed curves and transient graduation phases. Entry requires configured real liquidity, total fees including recipient-specific opening tax, estimated impact/gas, cooldown, position count, transaction count, daily spending and loss limits. Size is the minimum of configured order size, remaining daily spend and available native balance above the fixed reserve floor plus gas allowance. No negative or zero-size order is submitted.

Existing positions exit on configured loss, take-profit or elapsed holding time. Trend Rider additionally uses a persisted price high-water mark. Entry-only budget/cooldown limits do not suppress an exit signal, although the wallet's independent permissions and transaction count still apply. Transition/recovery decisions explain why execution is unavailable rather than pretending to close a position.

Lookback-based plans require the configured minimum samples, coverage extending to the beginning of the lookback and a fresh final sample. Volume and trades come from confirmed CurveBuy/CurveSell or PoolManager Swap events. Native liquidity in a v4 pool is an active-range liquidity-derived amount and does not guarantee all of it is executable across ticks. Exact quotes/simulation remain required.

## Plans

| Public plan  | Entry                                                                                                                                                       | Exit and special handling                                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Early Bird   | Open v2 curve, launch age between minimum and maximum, verified provenance/quote and common liquidity/tax/impact filters                                    | Shared profit/loss/time exits. Current recipient tax is read, never assumed exempt. No first-block guarantee.                              |
| Trend Rider  | Price gain from the first sufficiently covered lookback sample exceeds `momentumBps`, with minimum event volume/trades                                      | Shared exits plus drawdown from persisted high-water price reaching `trailingBps`.                                                         |
| Quick Flip   | Sufficient lookback activity; configured expected move minus both fees, opening tax, estimated impacts/slippage and two gas budgets exceeds `minNetEdgeBps` | Shared exits, short editable duration, cooldown and rate caps. Expected move is a user hypothesis, not a forecast.                         |
| Dip Hunter   | Drawdown from maximum sampled lookback price exceeds `dipBps`, with liquidity/activity and retained-holder cohort above threshold                           | Shared exits. Missing/stale holder observations skip the signal.                                                                           |
| Launch Rider | Native v2 curve progress lies within the configured pre-graduation window and has advanced within `stallSec`                                                | Shared exits, stalled-curve time exit, and a separate post-graduation hold window. Holdings persist through unavailable transition phases. |

## Holder metric

The cohort is the set of addresses with positive indexed token balance at the beginning of the lookback. The retained fraction is the count still positive at the confirmed observation block divided by cohort size, in basis points. Zero/burn and known curve/PoolManager/hook addresses are excluded. Balances derive from complete Transfer-event backfill, not volume, not a third-party undocumented endpoint and not one quote-asset valuation. This is address retention, not person retention: Sybil addresses and dust balances can inflate it. A fully backfilled deployment start block is required before production use. Unknown or empty cohorts produce no signal.

## Parameters

| Field(s)                                      | Units / meaning                                                                     |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `orderWei`, `budgetWei`                       | Maximum input per entry; total nominal funding budget used to compute reserve floor |
| `reserveBps`                                  | Fraction of nominal budget kept unspent; 0–9500                                     |
| `maxPositions`, `maxDailyTrades`              | Portfolio position cap; UTC daily transaction cap                                   |
| `maxDailySpendWei`, `maxDailyLossWei`         | Daily actual buy spend limit; conservative realized-plus-unrealized loss gate       |
| `maxSlippageBps`, `maxImpactBps`, `maxFeeBps` | Execution tolerance, impact estimate, total fee/opening-tax ceiling                 |
| `minLiquidityWei`, `maxGasWei`                | Real native liquidity threshold; upper gas-cost budget per transaction              |
| `staleAfterSec`, `cooldownSec`, `maxHoldSec`  | Maximum observation age, interval between fills, maximum holding duration           |
| `minAgeSec`, `maxAgeSec`                      | Early Bird launch-age interval                                                      |
| `lookbackSec`, `minSamples`                   | Observation window and minimum count; insufficient coverage fails closed            |
| `minVolumeWei`, `minTrades`                   | Confirmed native volume and event count in the lookback                             |
| `momentumBps`, `trailingBps`                  | Trend entry gain; exit from highest observed price                                  |
| `takeProfitBps`, `stopLossBps`                | Price-move triggers relative to entry price                                         |
| `dipBps`, `minRetentionBps`                   | Drawdown trigger; retained-holder fraction                                          |
| `expectedMoveBps`, `minNetEdgeBps`            | Quick Flip user-specified hypothetical move; minimum remaining edge after costs     |
| `graduationMinBps`, `graduationMaxBps`        | Launch Rider progress window                                                        |
| `stallSec`, `postGraduationHoldSec`           | Progress-stall limit; maximum post-pool holding time                                |

The UI exposes all parameters. Fields irrelevant to the chosen plan remain part of the explicit version and are visible in review. Initial values in `shared/config.ts` are editable, uncalibrated engineering examples; neither selecting nor testing them authorizes live trading. Quote assets other than native ETH and legacy factories are deliberately unsupported.
