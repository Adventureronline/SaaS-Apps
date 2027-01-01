-- RunbookRehearsal PostgreSQL schema (SQLite fallback uses same table via app/db.py)
-- Counts only: runbook contents and secrets are never stored server-side.
CREATE TABLE IF NOT EXISTS drill_log(
  id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT now(),
  steps INTEGER NOT NULL, readiness INTEGER,
  pass INTEGER NOT NULL, fail INTEGER NOT NULL, blocked INTEGER NOT NULL);
-- Scoring mirrors src/lib.ts gaps()/drillScore(): unknown is never pass/fail/0.
