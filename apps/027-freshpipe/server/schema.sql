-- FreshPipe PostgreSQL schema (SQLite fallback uses same table via app/db.py)
CREATE TABLE IF NOT EXISTS runs(
  id TEXT PRIMARY KEY, pipeline TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '',
  interval_min DOUBLE PRECISION CHECK(interval_min>0), sla_min DOUBLE PRECISION CHECK(sla_min>0),
  ts TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'unknown'
    CHECK(status IN ('success','failed','running','unknown')),
  rows_written BIGINT CHECK(rows_written>=0), downstream TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_runs_pipeline_ts ON runs(pipeline,ts);
-- Freshness lag per pipeline = now - max(ts) over successful runs; a pipeline with
-- no successful run has NULL lag (NEVER RAN / UNKNOWN), never zero/fresh.
