-- ContractorWatch analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  grants INTEGER NOT NULL,
  critical INTEGER NOT NULL,
  expiring INTEGER NOT NULL
);
