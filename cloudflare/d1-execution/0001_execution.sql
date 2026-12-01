CREATE TABLE IF NOT EXISTS migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS auth_nonces (nonce TEXT PRIMARY KEY, address TEXT NOT NULL, message TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, csrf TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, owner TEXT NOT NULL, profile TEXT NOT NULL, config TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'draft', wallet TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), last_data_at TEXT, error TEXT);
CREATE INDEX IF NOT EXISTS agents_owner ON agents(owner);
CREATE TABLE IF NOT EXISTS configurations (agent_id TEXT NOT NULL REFERENCES agents(id), version INTEGER NOT NULL, config TEXT NOT NULL, hash TEXT NOT NULL, approved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY(agent_id,version));
CREATE TABLE IF NOT EXISTS jobs (agent_id TEXT PRIMARY KEY REFERENCES agents(id), due_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), lease_until TEXT, lease_owner TEXT, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL REFERENCES agents(id), version INTEGER NOT NULL, token TEXT, action TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS positions (agent_id TEXT NOT NULL REFERENCES agents(id), token TEXT NOT NULL, quantity TEXT NOT NULL, cost_wei TEXT NOT NULL, entry_price TEXT NOT NULL, high_water TEXT NOT NULL, opened_at TEXT NOT NULL, PRIMARY KEY(agent_id,token));
CREATE TABLE IF NOT EXISTS transactions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), version INTEGER NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, token TEXT NOT NULL, side TEXT NOT NULL, status TEXT NOT NULL, nonce INTEGER, hash TEXT UNIQUE, raw_tx TEXT, intent TEXT NOT NULL, receipt TEXT, error TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS fills (tx_id TEXT PRIMARY KEY REFERENCES transactions(id), agent_id TEXT NOT NULL, token TEXT NOT NULL, side TEXT NOT NULL, tokens TEXT NOT NULL, quote_wei TEXT NOT NULL, fees_wei TEXT NOT NULL, gas_wei TEXT NOT NULL, realized_wei TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS checkpoints (name TEXT PRIMARY KEY, block_number INTEGER NOT NULL, block_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chain_blocks (number INTEGER PRIMARY KEY, hash TEXT NOT NULL, timestamp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chain_events (block_number INTEGER NOT NULL, block_hash TEXT NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, address TEXT NOT NULL, topics TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(tx_hash,log_index));
CREATE TABLE IF NOT EXISTS markets (token TEXT PRIMARY KEY, curve TEXT NOT NULL, launched_at INTEGER NOT NULL, supported INTEGER NOT NULL, reason TEXT, snapshot TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS heartbeats (service TEXT PRIMARY KEY, ok INTEGER NOT NULL, message TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT INTO migrations(id) VALUES ('001') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS market_samples(token TEXT NOT NULL, block_number INTEGER NOT NULL, at INTEGER NOT NULL, price TEXT NOT NULL, volume TEXT NOT NULL, trades INTEGER NOT NULL, PRIMARY KEY(token,block_number));
CREATE TABLE IF NOT EXISTS transfers(token TEXT NOT NULL, block_number INTEGER NOT NULL, at INTEGER NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY(tx_hash,log_index));
INSERT INTO migrations(id) VALUES ('002') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS signer_requests (idempotency_key TEXT PRIMARY KEY, digest TEXT NOT NULL, raw_tx TEXT NOT NULL, hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS create_requests (owner TEXT NOT NULL, request_key TEXT NOT NULL, agent_id TEXT NOT NULL REFERENCES agents(id), PRIMARY KEY(owner,request_key));
ALTER TABLE create_requests ADD COLUMN digest TEXT;
ALTER TABLE fills ADD COLUMN fee_asset TEXT;
ALTER TABLE fills ADD COLUMN fee_amount TEXT;
INSERT INTO migrations(id) VALUES ('003') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS service_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, service TEXT NOT NULL, message TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT false, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT INTO migrations(id) VALUES ('004') ON CONFLICT DO NOTHING;

ALTER TABLE service_alerts ADD COLUMN telegram_sent_at TEXT;
ALTER TABLE service_alerts ADD COLUMN telegram_attempted_at TEXT;
ALTER TABLE service_alerts ADD COLUMN telegram_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE service_alerts ADD COLUMN telegram_error TEXT;
INSERT INTO migrations(id) VALUES ('005') ON CONFLICT DO NOTHING;

CREATE TABLE _loopi_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
INSERT INTO _loopi_revision VALUES(1,0);
CREATE TABLE _loopi_guard(ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO migrations(id) VALUES('d1-001');
CREATE INDEX jobs_due ON jobs(due_at,lease_until);
CREATE INDEX transactions_agent ON transactions(agent_id,created_at);
CREATE INDEX fills_agent ON fills(agent_id,at);
CREATE INDEX decisions_agent ON decisions(agent_id,id);
CREATE INDEX chain_events_block ON chain_events(block_number);
CREATE INDEX transfers_token_time ON transfers(token,at);
