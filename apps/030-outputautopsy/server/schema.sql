-- OutputAutopsy PostgreSQL schema (SQLite fallback uses same table via app/db.py)
-- No API-key column by design: the optional AI draft key never leaves the client.
CREATE TABLE IF NOT EXISTS incidents(
  id TEXT PRIMARY KEY, date TEXT NOT NULL, model TEXT NOT NULL,
  prompt_summary TEXT, bad_output TEXT, expected_output TEXT,
  category TEXT NOT NULL,              -- hallucination|pii-leak|toxic|wrong-action|format|cost-runaway|unknown
  severity TEXT NOT NULL,              -- sev1..sev4|unknown (unknown is never guessed)
  users_affected BIGINT,               -- NULL = unknown
  detected_by TEXT,
  status TEXT NOT NULL,                -- open|investigating|fixed|closed|unknown
  root_cause TEXT, fix TEXT,
  regression_test TEXT NOT NULL,       -- yes|no|unknown
  resolved_date TEXT,                  -- '' = not recorded; MTTR excludes it
  action_items TEXT NOT NULL,          -- JSON array [{text,due,done}]
  link TEXT,
  source TEXT,                         -- provenance, e.g. 'AI Incident Database'
  checked_at TEXT,                     -- ISO timestamp the source was fetched/checked
  is_sample INTEGER NOT NULL DEFAULT 0); -- 1 = SAMPLE row, labelled in exports
CREATE INDEX IF NOT EXISTS idx_incidents_category_model ON incidents(category, model);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
