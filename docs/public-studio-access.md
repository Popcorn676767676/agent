# Public studio access

On 26 October 2026 the owner explicitly requested removal of the application
gate and immediate deployment to the existing LOOPI site.

`EARLY_ACCESS_ENABLED` is now false. The home page, Agent studio and My agents
use the full application. The previous `/recording` entry also opens the public
application. Wallet sign-in is required for server-saved data; any verified
wallet can enter without submitting an application. Session, signature, CSRF
and per-wallet ownership checks remain enforced. Existing applications remain
stored for the administrator.

Local verification passed: TypeScript and production build, 24 API tests,
10 D1 adapter tests, and six desktop/mobile browser scenarios. The exact
release container also passed real ephemeral-wallet sign-in, session restoration,
empty agent-list access, anonymous denial and logout verification. These checks
created no funded wallets or financial operations.

The release overlays the deployed web image. A baseline build with the old
access flag matches the deployed frontend byte-for-byte. The deployed server
bundle changes only `EARLY_ACCESS_ENABLED` from true to false. The engine image,
engine revision, signer, database schema and execution configuration are retained.

Release evidence is in `artifacts/public-access-build.json`,
`artifacts/public-access-container-check.json`,
`artifacts/wrangler.public-access.json` and the corresponding deployment and
live-verification logs. This release opens studio access; it does not certify
trading performance or execute trades.

Published to <https://loopi.trade> on 26 October 2026. Worker version:
`38ebe1fb-fa03-49a8-a4ce-6f62e01639f4`. Web image:
`sha256:80e2310b9826dd88e712eebdd45a30349d2fe4e1177f875253c0cc35555ea009`.
Live verification confirmed the exact frontend asset, database liveness, a real
signature login from a new unfunded wallet, studio access without an application,
and session revocation after logout. No agent or financial operation was created.
GitHub was not pushed.
