ALTER TABLE markets ADD COLUMN pool_id TEXT;
ALTER TABLE live_markets ADD COLUMN pool_id TEXT;
INSERT INTO migrations(id) VALUES('d1-004');
