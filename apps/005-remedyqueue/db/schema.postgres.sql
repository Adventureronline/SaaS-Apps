-- RemedyQueue SQL layer (PostgreSQL variant)
-- Same model as schema.sqlite.sql, idiomatic Postgres types.
-- Status/severity values mirror the app (legacy values also accepted).
CREATE TABLE IF NOT EXISTS assets (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  exposure TEXT NOT NULL DEFAULT 'internal'
    CHECK (exposure IN ('internet','internal','isolated')),
  criticality TEXT NOT NULL DEFAULT 'normal'
    CHECK (criticality IN ('critical','high','normal','low')),
  owner TEXT
);

CREATE TABLE IF NOT EXISTS findings (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cve_id TEXT NOT NULL DEFAULT '',
  title TEXT,
  asset_id BIGINT NOT NULL REFERENCES assets(id),
  severity TEXT CHECK (severity IS NULL OR severity IN
    ('critical','high','medium','low','none','unknown')),
  cvss NUMERIC(3,1) CHECK (cvss IS NULL OR (cvss >= 0 AND cvss <= 10)),
  epss DOUBLE PRECISION CHECK (epss IS NULL OR (epss >= 0 AND epss <= 1)),
  kev BOOLEAN NOT NULL DEFAULT FALSE,  -- TRUE = known-exploited; FALSE = not flagged
  kev_due_on DATE,
  exposure TEXT CHECK (exposure IS NULL OR exposure IN ('internet','internal','isolated')),
  importance TEXT CHECK (importance IS NULL OR importance IN ('critical','high','normal')),
  owner TEXT,
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new','triaged','in-progress','fixed','verified',
                      'risk-accepted','false-positive',
                      'open','in_progress','accepted','false_positive')),
  discovered_on DATE NOT NULL,
  due_on DATE,
  fixed_on DATE,
  fix TEXT,
  evidence TEXT,
  source TEXT,
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  priority_score INTEGER,
  UNIQUE (cve_id, asset_id)
);

CREATE INDEX IF NOT EXISTS idx_findings_status_due ON findings(status, due_on);
CREATE INDEX IF NOT EXISTS idx_findings_owner ON findings(owner, status);
CREATE INDEX IF NOT EXISTS idx_findings_kev ON findings(kev, status);

CREATE TABLE IF NOT EXISTS finding_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  finding_id BIGINT NOT NULL REFERENCES findings(id),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  actor TEXT
);
