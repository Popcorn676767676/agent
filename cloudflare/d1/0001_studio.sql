CREATE TABLE auth_nonces (
  nonce TEXT PRIMARY KEY, address TEXT NOT NULL, message TEXT NOT NULL,
  expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX auth_nonces_expiry ON auth_nonces(expires_at);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
CREATE TABLE agents (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, profile TEXT NOT NULL, config TEXT NOT NULL,
  config_hash TEXT NOT NULL, request_key TEXT NOT NULL, request_digest TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','awaiting authorization','paused','archived')),
  wallet TEXT DEFAULT NULL CHECK(wallet IS NULL),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_data_at TEXT, error TEXT,
  UNIQUE(owner,request_key)
);
CREATE INDEX agents_owner ON agents(owner,created_at);
CREATE TABLE configurations (
  agent_id TEXT NOT NULL REFERENCES agents(id), version INTEGER NOT NULL,
  config TEXT NOT NULL, hash TEXT NOT NULL, approved_at TEXT NOT NULL,
  PRIMARY KEY(agent_id,version)
);
CREATE TRIGGER configuration_created AFTER INSERT ON agents BEGIN
  INSERT INTO configurations(agent_id,version,config,hash,approved_at)
  VALUES(NEW.id,NEW.version,NEW.config,NEW.config_hash,NEW.updated_at);
END;
CREATE TRIGGER configuration_changed AFTER UPDATE OF version ON agents
WHEN NEW.version <> OLD.version BEGIN
  INSERT INTO configurations(agent_id,version,config,hash,approved_at)
  VALUES(NEW.id,NEW.version,NEW.config,NEW.config_hash,NEW.updated_at);
END;
