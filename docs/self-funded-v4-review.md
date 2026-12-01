# Self-funded wallet v4 implementation review

Review identifier: `sha256-3332b6f915c88da9c4f0a65ddac23259feaddaa83d1befcc01499b8ec096920f`.

Prepared locally on 19 October 2026. This is a coding-agent implementation review, not an independent audit or proof of production bundler inclusion. No publication or real transaction was performed by this revision.

Deployment update: after the user's explicit approval, the prepared release was published on 19 October 2026. Web/engine Worker version `52fbf1a1-7c36-4884-8395-388582f1dbc8`, signer Worker version `9d4d2894-f4c5-4469-a364-e8a783230c4b`, image `sha256:100b1b76e9e9065e51da36ec35b01df7d875d9965322eedcc93423045aed7a1f`. The corresponding verified manifest was installed in both services. Production API checks verified the exact new creation bytecode in gas-estimation arguments and correct rejection for the unfunded ephemeral test owner. Authentication, isolation, funding gates and cleanup passed. At 19:40:40 UTC, the indexer had zero blocks remaining; scheduler, signer and market collection were healthy (47/47 observations, zero rejected). Existing Milo remains owner-paused with 0.00022 ETH, nonce zero, no gas charged and four expired operations, none pending. No real trading or owner transaction was sent by verification. A new owner-created v4 wallet and a canonical successful fill remain necessary for production trading acceptance.

## Incident and correction

Production v3 operations were rejected by Alchemy with RPC -32502. The deployed unstaked wallet executed SELFBALANCE in validateUserOp. ERC-7562 OP-080 prohibits this during unstaked validation. Ordinary gas estimation and direct EntryPoint handleOps integration did not test that restriction, so the previous release evidence was insufficient.

v4 removes the validation balance read. Validation still binds the EntryPoint, sender, exact trade calldata, configuration, nonce, signature, deadline, gas cap and cumulative daily/lifetime gas budgets. It accesses only its own storage, ecrecover and the allowed empty EntryPoint prefund call. Missing prefund fails the transfer. Trading balance and reserve are checked in execution after prefund. The signing service additionally rejects an operation unless the balance covers its missing prefund, reserve and buy amount before signing.

Reserve is a trading reserve, not a guarantee of free failed operations: an included failed operation still pays gas within the authorized cap. Gas costs remain conservatively committed to daily and lifetime budgets. The operator cannot withdraw, execute arbitrary calldata, authorize a paymaster or spend another agent's balance. Shared raw-transaction signing remains disabled.

Source: [ERC-7562 opcode and storage rules](https://ercs.ethereum.org/ERCS/erc-7562#opcode-rules), [Alchemy bundler errors](https://www.alchemy.com/docs/wallets/reference/bundler-rpc-errors).

## Verification

- `fork-self-funded-result.json` now records v4 at Robinhood block 92165317. The same fork reproduces v3's forbidden opcode using its frozen creation artifact, then checks v4 validation traces before five successful PONS curve/v4 trades. These checks restrict account opcodes, calls and storage scope; they do not implement provider reputation/mempool simulation. Owner withdrawals, graduation, exact fees and zero-ETH operation signer pass.
- `fork-milo-v4-result.json` reproduces an Early Bird purchase at block 92854557 with Milo's 0.00022 ETH deposit, 0.0001 ETH order, 0.00002 ETH reserve and 0.0001 ETH maximum gas authorization. Buy succeeded with gas 0.000008232612359244 ETH. Remaining wallet balance plus EntryPoint deposit exactly equals starting balance minus order and actual gas. No live funds or operator key were used.
- Contract tests cover exact compiler artifact, isolated funding, signature substitution, replay, expiry, gas caps, reserve protection after prefund, failed-operation gas accounting and owner-only withdrawal.
- Signer tests reject v3, insufficient total funds and changed permissions before committing a signature. v3 and v4 gas deposits remain readable and withdrawable. Exact old creation receipts remain verifiable using `config/self-funded-wallet-v3.json`.
- Recovery resumes each eligible agent independently: a pending operation belonging to another agent cannot hold it in Recovering. Same-agent pending operations, owner pauses, archive and integrity errors remain blocked. Freshness thresholds are unchanged.
- Frontend shows a replacement requirement for the incompatible contract, retains old withdrawal controls, copies the owner's strategy into a new draft only on request, and never claims funds have migrated. Desktop/mobile setup and withdrawal scenarios pass.

## Release boundary

New creation and signing require the exact v4 source review identifier. A v3 review string cannot enable v4. Prepare the matching manifest locally with `scripts/prepare-self-funded-release.ts`; it validates matching fork and Milo regression evidence, then verifies deployed protocol identities using read-only RPC.

Deploy web, engine, signer and the matching manifest only after explicit approval. No D1 migration is needed. The earlier paused scan-refresh change stays excluded from the release bundle. Existing v3 contracts are immutable: owner withdrawal, creation and funding of a new wallet are required; deploying the services does not change the old contract. Do not automatically restart paused agents, replace wallet addresses or mark an operation confirmed without canonical receipt verification.

After owner activation, production acceptance requires a canonical UserOperationEvent with success=true, the matching trade and fill/position, correct actualGasCost attribution and fresh service data. Local tests alone do not establish live inclusion or guarantee trading during a genuine provider outage.
