# Elysium mainnet launch

## Owner decision

On December 1, 2026, the launch owner requested deployment directly to Elysium mainnet (99901) without a public testnet run. The Elysium direct-mainnet record is bound to `0xeAdF628e229C596A8d3B09272203290F49F67857`. A release using this route leaves `testnetTestsPassed` false and records the verified fork evidence separately. Product launch approval does not authorize spending from an owner's wallet. The owner still confirms any wallet creation, funding or permission changes.

## Montra execution implementation review

`MontraExecution.sol` source `sha256-0174e7dc656a9efeffdaa09d20df05f1f94fb9ed67c3e7e75e18555964aa3fcb`. This is an implementation review by the coding agent. Independent audit and real bundler inclusion are outside its scope.

- The adapter binds the Elysium chain and the lens, router and hook runtime code. It accepts native HYPE exact-input swaps on the supported hook and validates quote amounts, minimum output and the realised balance changes before returning proceeds to the caller. Router approval is scoped to the sale amount and cleared. The wallet independently binds the adapter, owner, signed trade configuration, operation expiry, nonce and gas budget under the [wallet v4 implementation review](self-funded-v4-review.md).
- Upstream registry, venue contracts and EntryPoint retain protocol and governance risk. The manifest pins their current runtime identities and the launch scripts compare them with the approved owner package. The fork reproduces the agent flow with the canonical EntryPoint using isolated transactions and a simulated bundler transport. A real fill requires a canonical successful `UserOperationEvent` and a matching trade receipt.
