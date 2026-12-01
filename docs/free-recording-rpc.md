# Free RPC and bundler for the owner recording

Prepared and checked locally on 23 October 2026, then published to Cloudflare after explicit user authorization. No GitHub push or mainnet transaction was performed. Owner-only recording access and the public placeholder remain in place. Provider connectivity is restored, but live trading remains blocked until the existing index catches up; this is not yet evidence that a mainnet recording can proceed.

## Cause and replacement

Both saved Alchemy endpoints returned HTTP/RPC 429 with an explicit monthly-limit message. This affected ordinary chain reads and the bundler's EntryPoint/fee methods. Replacing only the state RPC would unblock wallet creation but leave autonomous trade submission unavailable.

The local profile is `config/free-recording-rpc.json`:

- Current state: `https://robinhood.drpc.org` (web, engine and private signer).
- History logs: `https://rpc.mainnet.chain.robinhood.com`. dRPC rejects the required large log ranges and is not the primary log endpoint.
- Historical contract state: `https://rpc-robinhood.blockmachine.io`, only for the indexer's read-only `eth_call`, with 2-second admission spacing. Current state and block headers stay on dRPC. Archive requests cannot submit transactions.
- RPC read admission: 250 ms per endpoint per process, with the existing shared admission, duplicate in-flight read coalescing and rate-limit backoff.
- Bundler: `https://public.pimlico.io/v2/4663/rpc`; provider `pimlico`.
- Pimlico fee selection uses `pimlico_getUserOperationGasPrice().fast`. Existing Rundler configuration remains the default. Invalid/unknown provider settings and malformed fees fail closed.
- Public Pimlico calls, including submissions, are spaced by 3.5 seconds in the engine. No automatic submission retries or provider failover were introduced. Existing durable reconciliation remains responsible for ambiguous submissions.

No API key, account registration or paid plan is required for these public endpoints. Network gas is still paid from the agent's deposit. This is a limited owner demonstration profile, not a production capacity guarantee.

## Local evidence

- `artifacts/free-rpc-probe.json`: correct chain 4663; all seven reviewed deployed bytecode hashes match; current block, contract calls, temporary state overrides, balance, gas estimation, fee and bounded 10,000-block event reads pass.
- `artifacts/free-bundler-probe.json`: Pimlico reports chain 4663 and the deployed EntryPoint v0.7 and returns inclusion fee recommendations. Saved bundler remains quota-blocked. Candide rejected chain 4663 and was not selected.
- `artifacts/free-bundler-estimation.json`: live Pimlico **read-only** gas estimation passes with transient synthetic-venue/account overrides, both preliminary and paid-fee passes. No operation was submitted. This is provider simulation acceptance, not mainnet inclusion evidence.
- `artifacts/free-recording-local-check.json`: actual application adapter and wallet-readiness checks pass, including `walletSetupReady=true`; isolated in-memory database; five actual indexer passes with confirmed checkpoint age 4–6 seconds. Live signing stays disabled and no agents are created. The script rejects methods outside its read-only allowlist.
- `artifacts/free-rpc-current-fork-result.json`: local Hardhat fork of mainnet block 95,887,690; current v4 wallet buys the real PONS token used by the existing fork fixture and sells the entire acquired position. Both EntryPoint operations succeed, token balance returns to zero, operator has zero ETH, validation trace regression passes. All transactions and reported hashes exist **only on the local fork**.
- 108 focused tests passed: 97 across bundler adapters, request pacing, history/log reads, hosting, setup messaging, gas preparation and reconciliation; 11 for private signer and release configuration. TypeScript and production build passed.

The old historical fork at block 92,165,317 could not load state from the official public RPC (`historical state ... is not available`). The fresh-block fork above passed. Current reads/history logs do not imply full archival-state support. Never erase or advance a persisted production coverage checkpoint to hide an outage; any unavailable old state is a blocker to inspect.

## Reproduce locally

```powershell
npx tsx scripts/check-free-recording-rpc.ts

$env:PROBE_BUNDLER_URL='https://public.pimlico.io/v2/4663/rpc'
$env:PROBE_RPC_URL='https://rpc.mainnet.chain.robinhood.com'
$env:PROBE_BUNDLER_PROVIDER='pimlico'
$env:PROBE_REPORT_PATH='artifacts/free-bundler-estimation.json'
npx tsx scripts/check-bundler-estimation.ts

$env:PONS_FORK_RPC_URL='https://rpc.mainnet.chain.robinhood.com'
$env:PONS_FORK_BLOCK='latest'
$env:PONS_FORK_CHECK_SELL='true'
$env:PONS_FORK_REPORT_PATH='artifacts/free-rpc-current-fork-result.json'
npx tsx scripts/fork-milo-v4.ts
```

Run sequentially to share the public IP's bundler allowance. Production manifest fixtures are read as public identity evidence; no production private key is loaded.

## Authorized publication scope

The RPC/bundler change and clearer English request-limit message were published using release overlays against the previously deployed images. Owner-only recording access and the public placeholder were preserved. Current release configs are under `artifacts/wrangler.execution.json` and `artifacts/wrangler.signer.json`; the root config is a standby template and must not be deployed for this release. Unrelated working-tree changes were excluded from container images.

Apply the profile's state RPC to both the web/engine service and the separate private signer; replace the bundler endpoint and select Pimlico in the engine. Forward RPC pacing to all three services. Preserve D1, manifest, wallet policies, keys, confirmations and coverage checkpoints. The engine is the only bundler caller; do not add uncoordinated replicas using this per-process/IP budget.

After an approved rollout, verify actual signer health, index catch-up and worker readiness on the deployed service before recording. Local success is not evidence of Cloudflare egress capacity or successful mainnet inclusion. Owner wallet confirmation and trading start remain manual. Public providers have rate limits and may throttle or become unavailable; no readiness/safety checks are bypassed.

## Recovery verification

The persisted index was more than two days behind. Its checkpoint and coverage anchor were not reset or advanced manually. The primary public log endpoint counts the PoolManager address and event topic toward its 1,000-selector cap; pool groups now contain at most 998 IDs while retaining all filters.

`artifacts/free-index-replay-check.json` records a successful isolated replay of blocks 93,996,707–93,997,706 using 3,547 public market records copied read-only from production. Storage was local PGlite with the production D1 batch-size limit; the coverage anchor was unchanged. It took 63 seconds and made 212 reads, including three archive contract calls. No production write or external transaction occurred during that test. A proposed 10,000-block catch-up window was too slow in the live-provider replay and was removed before deployment; the existing 1,000-block catch-up bound remains.

`artifacts/free-rpc-browser-check.json` records eight passing desktop/mobile checks of owner access and public placeholders. Anonymous private APIs and a real ephemeral non-owner login were also denied studio access. The latest health snapshot is `artifacts/free-rpc-latest-health.json`: wallet setup is available, but a healthy signer alone does not mean trading readiness. Do not begin the trade recording while market coverage or execution-worker blockers remain.

The recovery overlay was deployed as Cloudflare worker version `45f96c13-5b8f-4681-96d6-27f1d055868b`, engine image `sha256:c6fe087ee5b611b8b9a7a351b512db758dc2272cc24798894b514a6bb32045e6`. Web and signer images were unchanged by this second rollout. The exact frontend, private API denial, and all eight browser checks passed again after deployment. The 11:27 UTC health check reported `walletSetupReady=true` and a healthy signer, while trading still correctly reported unsynchronized coverage. No agents were active (37 archived, 2 draft, 15 paused).

## Provider documentation

- [Robinhood official connection settings and public endpoint limitations](https://docs.robinhood.com/chain/connecting/)
- [Pimlico public endpoint: keyless access and 20 requests/minute/IP](https://docs.pimlico.io/references/bundler/public-endpoint)
- [Pimlico fee recommendation format](https://docs.pimlico.io/references/bundler/endpoints/pimlico_getUserOperationGasPrice)
- [Blockmachine Robinhood public archive endpoint](https://blockmachine.io/docs/robinhood-rpc)
