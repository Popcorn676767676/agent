# Private services preparation

**Current storage update:** the application and execution storage are now Cloudflare D1. Neon has been disconnected from the deployed Worker. The prepared signer also supports the private D1 service; it still has not been deployed or activated. D1 includes the equivalent notification schema, but Telegram is postponed. Follow the current [D1 launch handoff](launch-handoff.md); PostgreSQL references below describe the earlier preparation and local tests.

## Release status and spending constraint

The owner requested no additional spending on 18 October 2026 and subsequently postponed Telegram. The existing web/engine images have been updated, but the separate cloud signer has not been provisioned and notification delivery remains disabled. No new cloud container was created, no additional plan enabled, no mainnet transaction sent and no Telegram message sent. See [the current deployment and migration evidence](launch-handoff.md).

Cloudflare Workers Paid is not a flat-rate allowance for continuously running containers. It includes 25 GiB-hours of container memory per month; additional active memory, CPU and disk are metered. Three basic 1 GiB containers continuously awake cannot fit that memory allowance. Do not activate the current continuous engine under a zero-extra-spend requirement. A different intermittent execution architecture would need separate implementation and acceptance, and would not remove transaction gas costs. [Cloudflare pricing](https://developers.cloudflare.com/containers/platform/pricing/).

## What is implemented

- A separate `loopi-signer` Worker/Container with no public workers.dev or preview route. The engine has a service binding and an outbound HTTP interception for the exact reserved origin `http://loopi-signer.internal`. Only approved routes and an authenticated service token reach the container. The API/web container receives no signer or Telegram secrets.
- Initial signer provisioning is keyless and rejects key injection. Signing is disabled even if a process flag is accidentally changed. A reviewed activation release with secure operator-key mounting remains required; provisioning is not live signing.
- Engine standby mode starts no indexer or execution loops. Its private preflight checks unauthorized rejection, authenticated identity and rejection of signing. Cloudflare preflight is off by default. The local Docker probe does not attest Cloudflare's actual outbound transport.
- Optional Telegram incident delivery with explicit enablement, durable leases, five-minute retry cooldown, twelve-attempt limit, confirmed-delivery tracking and no paid broadcasts. Raw errors, wallet addresses, balances and profiles are excluded from outgoing messages. A crash after Telegram accepts a message but before database confirmation can produce a duplicate.
- Migration `005_telegram_delivery.sql` is additive and idempotent and is now applied to Neon. Delivery remains disabled. It runs within the execution worker, so a separate external uptime monitor remains necessary to detect a completely stopped host.

## Earlier private-service validation

`npm run typecheck` and the full suite pass: 112 tests passed, one optional fork test skipped. Both Worker bundles pass Wrangler dry-run. `node scripts/check-local-services.mjs` passes against disposable PostgreSQL 18 and the built Linux runtime: concurrent migrations 001–005, standby engine, authenticated signer reachability, unauthorized rejection, null operator, signing rejection and zero financial rows. The test uses an internal-only Docker network, no production credentials and no blockchain connection, and removes its containers, volumes and network afterwards.

Earlier local runtime image manifest: `sha256:3cd24f6868c187ed3df12281e0d92b27227fbe213b77ddaf97d82c2886a9290c`. This preparation image was not published; the current published image and subsequent tests are recorded in `launch-handoff.md`. Local evidence: `artifacts/local-services.json` and `artifacts/container-vulnerabilities-private-signer.json`. Remaining OS findings still require applicability review before financial production; passing application tests does not replace that review.

## Optional Telegram setup — postponed by the owner

1. Create a dedicated bot through [the official BotFather](https://t.me/BotFather), using `/newbot`.
2. Save its token only in the ignored local file `secrets/telegram-bot-token.txt`. Do not paste it into chat, source files, screenshots or a browser URL.
3. Open the new bot in a private chat and send `/start`.
4. Run `npx tsx scripts/setup-telegram.ts`. It verifies `getMe`, reads updates without acknowledging them, accepts exactly one private `/start` chat and saves its ID to `secrets/telegram-chat-id.txt`. It does not send any message, upload credentials or enable delivery. An existing webhook or multiple private chats requires manual destination verification.
5. After the owner verifies the destination and authorizes notifications, upload both values as encrypted secrets only to the execution Worker, apply migration 005 and explicitly enable `TELEGRAM_ALERTS_ENABLED`. Verify one test notification before relying on delivery. Do not turn on background execution solely to test Telegram under the current budget restriction.

The integration uses the official [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage). Telegram never authorizes a trade or receives a wallet key.

## Future cloud rollout after cost approval

Build, scan and push the reviewed runtime digest first. Then generate release configurations using:

```powershell
node scripts/prepare-cloudflare-release.mjs registry.cloudflare.com/6c4e2529b633191e7377f2324122c3ae/loopi-runtime@sha256:<verified-digest> --private-signer
```

This only writes ignored artifacts. Deploy `artifacts/wrangler.signer.json` before `artifacts/wrangler.execution.json`, then provision encrypted database/RPC/service-token secrets through stdin. Never upload an operator key to the web Worker. The default `wrangler.jsonc` deliberately has no dependency on a not-yet-deployed signer; only the generated private profile adds the binding. All execution flags stay false. A bounded standby preflight and encrypted database/secret verification must pass on Cloudflare before claiming the private cloud connection works.

## Remaining live-trading prerequisites

The supplied owner address is `0x669513beb2276E671780c6A6f75E3859915f0CaA`; it is not a financial signature or a dedicated operator key. D1-to-Neon settings/history migration and routing cutover are complete. Remaining work includes an affordable execution/backfill design, deployed-container recovery and database restore tests, independent contract review, compatible public-testnet lifecycle evidence, verified deployed wallet/executor/quoter contracts, private operator-key provisioning, incident monitoring and exact owner wallet approval of deployment/funding/markets/limits/expiry. These items cannot be replaced with false readiness flags. Do not ask the owner to transfer trading funds before the deployment and permission path has passed acceptance.
