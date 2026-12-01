# Local fork verification — 18 October 2026

**The full curve-to-v4 integration passed on a Cancun-capable Hardhat EDR fork.** `scripts/fork-cancun.ts` is the successful runner; `docs/fork-cancun-result.json` records the observed block, source hashes, settlement values, and assertions. Live trading remains disabled pending the separate deployment, public testnet, security review, and operational requirements.

All signed transactions were sent to in-process local EVMs using newly generated accounts. The official Robinhood RPC received read-only requests. No mainnet or public testnet transaction was broadcast.

## Successful Cancun verification

Hardhat 3.20.0 was installed as a development dependency. [Official Hardhat documentation](https://hardhat.org/docs/reference/configuration) supports Cancun in EDR simulated networks. The test uses chain 4663 with generic Cancun EVM rules; this checks the deployed contracts' EVM behavior, not Arbitrum sequencing or L1 finality. Mining one local successor block allows EDR to use the explicit Cancun configuration without requiring a historical activation table for chain 4663.

Successful run:

- Source block **91,896,438**.
- Source block hash `0xdd02e4e568d603fb5ed21e1b4983e04f60b4a7ebb61b1c09e68950d273716968`.
- Real factory-discovered token `0x92c937fda783e3ef1ed16879701CD2fF1457cca4`.
- Script exit code **0**; seven verification groups passed.

The runner deployed the current LOOPI wallet, v4 executor, and quoter locally against the actual forked PONS contracts. It verified curve buy/sell, allowance clearing, pause rejection, owner withdrawal and resume. A 10 ETH completion request spent **4.329397051520073877 ETH**, refunded the remainder, and reached phase 2 with a real v4 pool.

Both v4 directions passed through the real PoolManager and hook. The reverted-swap quoter's output exactly equalled the subsequent settled output. Separate base fees and creator taxes matched integer-floor calculations from actual hook events. A sell returned **1.056222222222222225 ETH** after its fees. A 0.001 ETH v4 buy also settled successfully. The executor retained neither ETH nor tokens. Final owner withdrawals cleared the wallet's remaining ETH and tokens.

Run the successful verification with:

```powershell
npm exec tsx scripts/fork-cancun.ts
```

It defaults to a freshly pinned public-RPC snapshot and logs the selected block and token. For reproducible regression runs, supply an archive endpoint through `PONS_FORK_RPC_URL` and a decimal `PONS_FORK_BLOCK`. Ephemeral keys are generated in memory and never written to the report. The local transaction hashes in the report are **not** Robinhood Chain transactions.

The earlier Ganache attempt below is retained to explain the runner change. Its runtime limitation has been resolved by EDR and is not a remaining integration blocker.

## Earlier Ganache results

The original evidence block, 91,875,542, could not be forked from the official public endpoint. The preflight `eth_getTransactionCount` request returned RPC error `-32000`: `historical state 34f8f4189e38a94a137c9bcfd62682fc772b1701a1e95c0211621c2ecb9544fe is not available`. A durable archive endpoint is required for reproducible historical-fork tests.

A fresh snapshot was then pinned at block **91,890,111**, hash `0x57ceb2687d634d3021760157643361e13668bc4d9d2c6a7cc54476e335c9e40e`. The token was discovered from real factory logs: `0x6D394DbF855374c9DF0a27fF00c5Ba3A8F508114`. The factory, curve, token, hook and PoolManager state were fetched from Robinhood Chain. Local LOOPI contracts were compiled from the current application sources and deployed only on the fork.

These assertions passed before the integration test reached its blocker:

- Restricted wallet creation and explicit operator/market policy installation.
- Native ETH purchase against the actual deployed PONS curve, with tokens credited to the agent wallet.
- Sale against that curve, with token allowance reset to zero.
- Pause rejecting operator trading, owner withdrawal, and resume.
- An oversized purchase exhausting the curve allocation, receiving a partial-fill refund, and moving the launch into phase 1 (`Swept`).

The subsequent permissionless `createGraduatedPool(token)` transaction reverted on the local fork. Its **local-only** transaction hash was `0x2fdffd1a4a50d570f0e36454a07f2e2ec390bb274960038d432f3d06d09ca7e5`. The test therefore did not reach a successful pool creation, v4 quote, or v4 exit. This local hash is not a transaction on Robinhood Chain and must not be linked to its explorer as a completed trade.

## Confirmed EVM compatibility blocker

Installed Ganache is 7.9.2 and exposes hardfork support only through Shanghai. The explorer-verified deployed PoolManager was compiled for **Cancun** and uses `TLOAD`/`TSTORE` for its lock and flash-accounting state.

An isolated read-only probe at fresh block **91,890,633** confirmed the incompatibility:

```text
PoolManager.exttload(bytes32(0)) on official RPC:
0x0000000000000000000000000000000000000000000000000000000000000000

Same call on the Shanghai Ganache fork:
VM Exception while processing transaction: invalid opcode
```

The exact graduation revert was not traced to an individual opcode. However, the independent probe proves this Ganache runtime cannot execute the deployed PoolManager's transient-storage path. A failed graduation in this runtime is not evidence that graduation fails on Robinhood Chain, nor can mocked swaps establish compatibility with the real v4 deployment.

Ganache also prints a missing native µWS binary warning under Node 24 and falls back to JavaScript. That warning did not prevent the successful local curve trades and is separate from the Cancun incompatibility.

## Reproduction

Default test runs skip the network-dependent fork test. Explicitly run the original pinned snapshot with an archive-capable endpoint:

```powershell
$env:PONS_FORK_TEST = 'true'
$env:PONS_FORK_RPC_URL = '<read-only archive RPC URL>'
npm exec vitest run tests/fork.test.ts
```

To select and log a fresh snapshot from the public endpoint:

```powershell
$env:PONS_FORK_TEST = 'true'
$env:PONS_FORK_BLOCK = 'latest'
npm exec vitest run tests/fork.test.ts
```

`PONS_FORK_BLOCK` also accepts an explicit decimal block number. `latest` selects a recently launched token from factory logs, so it is diagnostic rather than a stable regression fixture. The test leaves the full v4 assertions in place and fails when they cannot execute; it does not report skipped venue verification as success.

`npm run typecheck` passed after adding this test. The final targeted fresh-fork test completed in 46.42 seconds with **one failing integration test**, after the successful intermediate assertions listed above.

## Remaining follow-up

An archive endpoint is still needed to replay the same historical block after public-RPC pruning. Broaden scenarios to rescue, phase changes between quote and execution, and receipt reconciliation. A public testnet round trip, independent review, production contract deployment, funding, scoped operator authorization, and operational monitoring remain separate requirements. A successful local fork does not establish production readiness or authorize live activation.
