-- ReadinessDeck analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  releases INTEGER NOT NULL,
  go_count INTEGER NOT NULL,
  nogo INTEGER NOT NULL
);
