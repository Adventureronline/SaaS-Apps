-- RotateWise v0.2.0 PostgreSQL schema (SQLite fallback used when DATABASE_URL unset)
-- Metadata only: there is deliberately NO column that can hold a secret value.
-- environment defaults to 'unknown' (needs classification) — never the lax
-- dev policy. Exception expiry is a local calendar date, honored through
-- that day. source/imported_at carry provenance; rotation_enabled is the
-- cloud-reported auto-rotation flag (NULL = not reported).
CREATE TABLE IF NOT EXISTS secret_metadata(
  id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, system TEXT, owner TEXT,
  environment TEXT NOT NULL DEFAULT 'unknown'
    CHECK (environment IN ('prod','staging','dev','unknown')),
  kind TEXT NOT NULL DEFAULT 'other', created_at DATE, last_rotated_at DATE,
  policy_days_override INTEGER,
  dependents JSONB NOT NULL DEFAULT '[]', criticality TEXT DEFAULT 'medium',
  exception JSONB, evidence_url TEXT, notes TEXT,
  source TEXT NOT NULL DEFAULT 'manual', imported_at DATE,
  rotation_enabled BOOLEAN,
  recorded_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_secret_owner ON secret_metadata(owner);
CREATE INDEX IF NOT EXISTS idx_secret_env ON secret_metadata(environment);
CREATE UNIQUE INDEX IF NOT EXISTS idx_secret_identity
  ON secret_metadata (lower(name), lower(coalesce(system,'')), environment);
CREATE TABLE IF NOT EXISTS rotation_audit(
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(),
  action TEXT NOT NULL, secret_name TEXT NOT NULL, detail TEXT);
