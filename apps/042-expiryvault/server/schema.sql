-- ExpiryVault analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  documents INTEGER NOT NULL,
  overdue INTEGER NOT NULL,
  expiring INTEGER NOT NULL
);
