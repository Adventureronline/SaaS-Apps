-- FlagJanitor analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  flags INTEGER NOT NULL,
  cleanup INTEGER NOT NULL,
  review INTEGER NOT NULL
);
