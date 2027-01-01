-- ProbeDeck PostgreSQL schema (SQLite fallback uses same table via app/db.py)
-- Scored runs only. No API keys are accepted or stored by this server, ever.
CREATE TABLE IF NOT EXISTS runs(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('offline','live')),
  partial BIGINT NOT NULL DEFAULT 0,
  score_json TEXT NOT NULL);  -- scorecard JSON computed by app/main.py
CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at);
