-- RenewalDeck analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  contracts INTEGER NOT NULL,
  alerts INTEGER NOT NULL,
  unknowns INTEGER NOT NULL
);
