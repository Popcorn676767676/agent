# PONS integration verification

Observed 18 October 2026. This is read-only deployment and source evidence, **not** approval for live trading or evidence of successful LOOPI transaction execution.

## Network and deployment evidence

[Robinhood's connection documentation](https://docs.robinhood.com/chain/connecting/) identifies mainnet chain 4663 and `https://rpc.mainnet.chain.robinhood.com`; testnet is 46630. The public endpoint is rate-limited and is not recommended for production indexing. Our direct `eth_chainId` call returned `0x1237` (4663). Reads in `config/pons-evidence.json` are pinned to block **91,875,542**, hash `0xa16f9e99c60e03bc87cab560360a15ec896c26714e4f9a6bc1da39036def9553`.

All nine addresses listed in [PONS v2 documentation](https://docs.ponsfamily.com/v2) returned nonempty runtime bytecode. Factory, hook, deployer, and PoolManager bytecode exactly matched the corresponding explorer-verified runtime. Code hashes, byte lengths, RPC observations, and source links are in the machine-readable evidence file. An address or bytecode match does not establish contract safety.

| Contract | Address |
| --- | --- |
| Factory | `0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e` |
| Hook | `0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044` |
| PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` |
| PositionManager | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

PoolManager, PositionManager and Permit2 addresses above were read from the factory, not inferred from another network's deployment list.

## Documentation drift and audit status

PONS documentation describes a five-second opening tax and closed public launches. At our pinned block the factory returned `snipeTaxSeconds() == 3` and `launchEnabled() == true`; the sample curve also returned three seconds. The application must read per-launch and recipient-specific settings, not hardcode the narrative defaults. Documentation lists SB Security, Dingbats and Pashov reviews as in progress with no closed audit. No completed audit report was verified in this work. [PONS disclosures](https://docs.ponsfamily.com/v2)

## Source and ABI provenance

`config/abi/factory.json`, `memeHook.json`, `launchDeployer.json`, and `poolManager.json` contain ABIs obtained from the official network explorer. Their `*-explorer.json` files retain compiler metadata, source, and bytecode. PONS source dependencies are preserved with their MIT headers. The following technical findings were checked against this downloaded verified source:

- [Factory source and verification](https://robinhoodchain.blockscout.com/address/0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e?tab=contract).
- [Hook source and verification](https://robinhoodchain.blockscout.com/address/0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044?tab=contract).
- [PoolManager source and verification](https://robinhoodchain.blockscout.com/address/0x8366a39CC670B4001A1121B8F6A443A643e40951?tab=contract).

The example token `0x8567c14e7cD0AFdb41bf1b31e63E798850f59069` and curve `0xD15a88e00aD21F422f6F7A0FEf8dC0Dd444ccc7F` were obtained from an actual factory `TokenLaunched` event at block 91,875,101, transaction `0x4d57165eb159c8ae0f7501c43f2f73ba9163649daf075301566c974e4c1fba37`, log index 4. A direct RPC log query confirmed that event. `getLaunchedToken` returned `exists=true` and the same curve; reciprocal `curve.factory`, `curve.token`, `token.launchFactory`, and `token.curve` reads agreed. Both had bytecode. Their individual explorer responses did not establish source verification, so `sourceCompilationVerified` remains false. Factory/deployer source verification and reciprocal provenance are recorded separately from individual bytecode reproducibility.

`curve-documented-minimal.json` is deliberately named: it is a minimal interface assembled from documented/source signatures and exercised for state reads. It is not represented as a separately explorer-verified curve ABI.

## Curve settlement and exact arithmetic

The preserved `PonsV2BondingCurve.sol` and `PonsV2BondingCurveMath.sol` implement integer constant-product arithmetic. Read `getReserves` for pricing; real cash reserves and accrued fees are different quantities. For a buy, independently floor the base fee, creator tax, and active recipient-specific snipe tax from the gross input. Price the remaining input. Sells price token input first, then separately floor base fee and creator tax on gross quote output.

On a buy larger than the sellable allocation:

1. Clamp output to sellable tokens.
2. Compute net input as `floor(tokensOut * quoteReserve / (tokenReserve - tokensOut)) + 1`.
3. Gross up with ceiling division by `10000 - feeBps - creatorTaxBps - effectiveSnipeBps` and cap at received input.
4. Recompute each fee on actual spend.
5. Enforce `spent * minTokensOut <= received * tokensOut`.
6. Return `received - spent` to **msg.sender**, not the output recipient.

Thus `minTokensOut` on a partial buy is a proportional price bound. The wallet must accept refunds and account for actual input and output. A separate hard minimum quantity is a different policy and must be enforced by the adapter when required. `CurveBuy.quoteIn` records actual spend; its `fee` includes the opening tax, while `tax` is creator tax. Sell `minQuoteOut` is an absolute minimum. Fixed-point calculations should also reject unsupported overflow-sized inputs and zero-output trades.

## Routing, transitions, and liquidity

The factory launch tuple is `(address token,address curve,address deployer,address creatorFeeRecipient,address pairToken,uint256 graduationThreshold,uint24 poolFee,int24 tickSpacing,uint16 creatorTaxBps,bool buybackEnabled,uint8 phase,uint256 sweptQuote,uint256 sweptTokens,uint256 sweptAt,bool exists)`.

Phase 0 uses the curve only while eligible; buys additionally require positive sellable allocation and sells must reject `readyToGraduate=true`. Phase 1 is swept with no usable curve/pool route. Phase 2 uses v4. Phase 3 is rescued and must not trade automatically. Re-read the phase before preparing execution and simulate the exact call. Do not infer routing solely from past events.

Build the v4 PoolKey from sorted token/quote addresses, the launch's `poolFee` and `tickSpacing`, and its verified hook. Native ETH is address zero. The observed sample has poolFee 0, tickSpacing 200. Do not copy those values to unrelated launches. Pool identity is `keccak256(abi.encode(currency0,currency1,uint24 fee,int24 tickSpacing,hooks))`.

Verified hook `_afterSwap` ignores sender and hookData, so empty `0x` hook data is compatible with this hook version. It does not restrict the swapping router. `_beforeInitialize` requires the factory as initiator; external callbacks are restricted to PoolManager. For exact-input swaps, the fee is taken on the unspecified/output currency. Base fee and creator tax are separately floored. The hook takes that currency from PoolManager and returns a positive `afterSwap` delta; a router must settle the **returned net swap delta**, not calculate gross output independently. An independent adapter must restrict unlock callbacks to PoolManager, bind the callback to its pending swap, settle all currency debts, and deliver credit to the authorized wallet. Source inspection alone does not replace a successful fork swap test.

## Indexer interfaces

```solidity
event TokenLaunched(address indexed token, address indexed curve, address indexed deployer, address pairToken, uint256 launchConfigId, uint256 graduationThreshold);
event CurveBuy(address indexed buyer, address indexed recipient, uint256 quoteIn, uint256 tokensOut, uint256 fee, uint256 tax);
event CurveBuyRefunded(address indexed buyer, uint256 refund);
event CurveSell(address indexed seller, address indexed recipient, uint256 tokensIn, uint256 quoteOut, uint256 fee, uint256 tax);
event LaunchSwept(address indexed token, uint256 quoteOut, uint256 tokenOut);
event PoolGraduated(address indexed token, uint256 positionId, uint256 tokenAmount, uint256 pairTokenAmount);
event AutoGraduationFailed(address indexed token, uint256 gasRemaining);
```

Index canonical logs keyed by chain/block hash/transaction hash/log index; checkpoint only after successful durable processing, roll back orphaned blocks, and reconcile receipts. Event signatures do not prove finality. Older PONS stacks require their own factory/hook provenance and are not implicitly compatible with this v2 configuration.

## Follow-up execution verification

The subsequent Cancun EDR fork completed the real curve-to-v4 lifecycle successfully, including both v4 swap directions, exact hook fees, refund handling, reverted-swap quotes matching settlement, and final withdrawals. See `docs/fork-verification.md` and `docs/fork-cancun-result.json` for its pinned block and source hashes. These later checks supersede the original source-only route-verification limitation. All transactions remained local; the snapshot above remains the original read-only deployment evidence.

## Remaining live blockers

- No LOOPI wallet/operator was deployed or funded on a public network, and no public testnet round trip was completed. Local deployment, authorization, and trading passed on the later fork only.
- No independent LOOPI contract security review or completed PONS v2 audit was established.
- The custom v4 adapter passed the documented real fork flow; independent security review and broader adverse-condition testing remain required before production activation.
- A production archive/indexing endpoint and operational monitoring/recovery configuration are still required. Public RPC access is a read-only verification success, not production readiness.
- Public testnet PONS v2 deployment addresses were not verified. Do not reuse mainnet addresses on testnet or claim a testnet integration from a local mock.

These findings are a dated snapshot. Before enabling execution, rerun chain identity, code hashes, provenance, settings, liquidity, phase, quote freshness, and simulation checks. Keep live execution disabled when a required check is missing or mismatched.
