CREATE TABLE IF NOT EXISTS recording_checkpoints (name TEXT PRIMARY KEY, block_number INTEGER NOT NULL, block_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recording_chain_blocks (number INTEGER PRIMARY KEY, hash TEXT NOT NULL, timestamp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recording_chain_events (block_number INTEGER NOT NULL, block_hash TEXT NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, address TEXT NOT NULL, topics TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(tx_hash,log_index));
CREATE TABLE IF NOT EXISTS recording_markets (token TEXT PRIMARY KEY, curve TEXT NOT NULL, launched_at INTEGER NOT NULL, supported INTEGER NOT NULL, reason TEXT, pool_id TEXT, snapshot TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS recording_market_samples(token TEXT NOT NULL, block_number INTEGER NOT NULL, at INTEGER NOT NULL, price TEXT NOT NULL, volume TEXT NOT NULL, trades INTEGER NOT NULL, PRIMARY KEY(token,block_number));
CREATE TABLE IF NOT EXISTS recording_transfers(token TEXT NOT NULL, block_number INTEGER NOT NULL, at INTEGER NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY(tx_hash,log_index));
CREATE INDEX IF NOT EXISTS recording_events_address_block ON recording_chain_events(address,block_number);
CREATE INDEX IF NOT EXISTS recording_events_block ON recording_chain_events(block_number);
CREATE INDEX IF NOT EXISTS recording_transfers_token_time ON recording_transfers(token,at);
INSERT INTO migrations(id) VALUES('d1-006') ON CONFLICT DO NOTHING;

