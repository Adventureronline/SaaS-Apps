-- VendorGate PostgreSQL schema (SQLite fallback uses same table via app/db.py)
CREATE TABLE IF NOT EXISTS assessments(
  id TEXT PRIMARY KEY, vendor TEXT NOT NULL, product TEXT,
  data_classes TEXT NOT NULL,               -- JSON array, e.g. ["personal","internal"]
  training TEXT NOT NULL CHECK(training IN ('yes','no','unknown')),
  retention_days BIGINT CHECK(retention_days>=0),  -- NULL = unknown, never passes
  subprocessors TEXT,                        -- NULL = unknown
  evidence_expiry TEXT,                      -- ISO date, '' = not recorded
  dpa TEXT NOT NULL CHECK(dpa IN ('yes','no','unknown')),
  region TEXT,
  exit_plan TEXT NOT NULL CHECK(exit_plan IN ('yes','no','unknown')),
  human_review TEXT NOT NULL CHECK(human_review IN ('yes','no','unknown')),
  criticality TEXT NOT NULL CHECK(criticality IN ('low','medium','high')),
  evidence_url TEXT, verdict TEXT NOT NULL,
  assessed_by TEXT, signoff_date TEXT, signoff_verdict TEXT);  -- frozen sign-off snapshot
CREATE INDEX IF NOT EXISTS idx_assessments_verdict ON assessments(verdict);
-- Verdicts are computed by app/main.py evaluate() mirroring the app:
-- BLOCK > INSUFFICIENT EVIDENCE > APPROVE WITH CONDITIONS > APPROVE.
