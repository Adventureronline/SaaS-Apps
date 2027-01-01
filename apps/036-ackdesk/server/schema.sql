-- AckDesk analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  people INTEGER NOT NULL,
  compliant INTEGER NOT NULL,
  policies INTEGER NOT NULL
);
