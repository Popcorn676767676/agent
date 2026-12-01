# Service incident history

`heartbeats` shows current health. `service_alerts` retains incidents after
recovery: service, safe reason, created_at, resolved, and resolved_at (UTC).
Repeated identical unhealthy heartbeats are deduplicated. A changed reason or
a new failure after recovery creates another incident. Subsequent healthy
heartbeats do not overwrite the first recovery timestamp.

Runtime and collector failures retain reviewed categories from nested causes:
timeouts, network codes, HTTP status, JSON-RPC codes, rate limiting and database
conflicts. Unknown errors are marked unclassified-error. Raw messages, stacks,
RPC URLs, request bodies and signed transactions are deliberately not persisted.
This does not identify every possible root cause. If the database itself cannot
accept writes, an incident cannot be guaranteed to persist.

Read incidents, including resolved ones, with:

```sql
SELECT service,message,created_at,resolved,resolved_at
FROM service_alerts ORDER BY created_at DESC LIMIT 50;
```

## Release prerequisite (requires separate deployment authorization)

Apply Cloudflare D1 migration `0003_alert_resolution.sql` before deploying this
runtime. Startup rejects a database missing d1-003. PostgreSQL/PGlite uses
`007_alert_resolution.sql` through the normal migration runner. Old resolved
incidents retain a null resolved_at because their historical recovery time is
unknown. Do not invent or backfill those timestamps.

No trading rules, protective limits, retry policy or recovery gates are changed.
