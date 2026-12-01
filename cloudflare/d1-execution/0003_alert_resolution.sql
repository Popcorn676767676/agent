ALTER TABLE service_alerts ADD COLUMN resolved_at TEXT;
INSERT INTO migrations(id) VALUES ('d1-003');
