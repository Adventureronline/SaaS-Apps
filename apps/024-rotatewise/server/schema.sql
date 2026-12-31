-- RotateWise PostgreSQL schema (SQLite fallback used when DATABASE_URL unset)
-- Metadata only: there is deliberately NO column that can hold a secret value.
CREATE TABLE IF NOT EXISTS secret_metadata(
  id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, system TEXT, owner TEXT,
  environment TEXT NOT NULL DEFAULT 'prod', kind TEXT NOT NULL DEFAULT 'api-key',
  created_at DATE, last_rotated_at DATE, policy_days_override INTEGER,
  dependents JSONB NOT NULL DEFAULT '[]', criticality TEXT DEFAULT 'medium',
  exception JSONB, evidence_url TEXT, notes TEXT,
  recorded_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_secret_owner ON secret_metadata(owner);
CREATE INDEX IF NOT EXISTS idx_secret_env ON secret_metadata(environment);
CREATE TABLE IF NOT EXISTS rotation_audit(
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(),
  action TEXT NOT NULL, secret_name TEXT NOT NULL, detail TEXT);
