-- CostWatcher analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  entries INTEGER NOT NULL,
  anomalies INTEGER NOT NULL,
  budgets INTEGER NOT NULL
);
