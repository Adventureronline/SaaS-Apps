-- SLAWatch analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  tickets INTEGER NOT NULL,
  breaches INTEGER NOT NULL,
  unknowns INTEGER NOT NULL
);
