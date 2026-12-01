CREATE TABLE IF NOT EXISTS early_access_requests (
  wallet TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO migrations(id) VALUES ('009') ON CONFLICT DO NOTHING;
