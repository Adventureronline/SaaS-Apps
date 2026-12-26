-- RemedyQueue SQL layer (SQLite variant)
-- Real schema for the vulnerability remediation register. The downloadable
-- app is local-first; this schema is the database proof + import target for
-- teams who want the queue in SQL. Dates are ISO-8601 text (YYYY-MM-DD).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  exposure TEXT NOT NULL DEFAULT 'internal'
    CHECK (exposure IN ('internet','internal','isolated')),
  criticality TEXT NOT NULL DEFAULT 'normal'
    CHECK (criticality IN ('critical','high','normal','low')),
  owner TEXT
);

CREATE TABLE IF NOT EXISTS findings (
  id INTEGER PRIMARY KEY,
  cve_id TEXT NOT NULL,
  title TEXT,
  asset_id INTEGER NOT NULL REFERENCES assets(id),
  severity TEXT CHECK (severity IN ('critical','high','medium','low')),
  cvss REAL CHECK (cvss IS NULL OR (cvss >= 0 AND cvss <= 10)),
  epss REAL CHECK (epss IS NULL OR (epss >= 0 AND epss <= 1)),
  kev INTEGER NOT NULL DEFAULT 0 CHECK (kev IN (0,1)),  -- CISA known-exploited
  owner TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','fixed','false_positive','accepted')),
  discovered_on TEXT NOT NULL,
  due_on TEXT,               -- SLA due date; NULL = not yet scheduled
  fixed_on TEXT,
  priority_score INTEGER,    -- transparent 0-100 heuristic, see queries.sql
  UNIQUE (cve_id, asset_id)  -- dedupe key, same as scanner CSV import
);

CREATE INDEX IF NOT EXISTS idx_findings_status_due ON findings(status, due_on);
CREATE INDEX IF NOT EXISTS idx_findings_owner ON findings(owner, status);
CREATE INDEX IF NOT EXISTS idx_findings_kev ON findings(kev, status);

CREATE TABLE IF NOT EXISTS finding_history (
  id INTEGER PRIMARY KEY,
  finding_id INTEGER NOT NULL REFERENCES findings(id),
  changed_at TEXT NOT NULL DEFAULT (datetime('now')),
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  actor TEXT
);
