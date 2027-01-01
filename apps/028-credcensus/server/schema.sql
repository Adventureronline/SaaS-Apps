-- CredCensus PostgreSQL schema (SQLite fallback uses same table via app/db.py)
-- Metadata ONLY: there is deliberately no column for a secret value.
CREATE TABLE IF NOT EXISTS credentials(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '',
  system TEXT NOT NULL DEFAULT 'unknown', env TEXT NOT NULL DEFAULT 'unknown', scope TEXT NOT NULL DEFAULT '',
  created DATE, expiry DATE, last_used DATE,
  shared BOOLEAN NOT NULL DEFAULT FALSE, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
  sample BOOLEAN NOT NULL DEFAULT FALSE, source TEXT NOT NULL DEFAULT 'manual', imported_at DATE);
CREATE INDEX IF NOT EXISTS idx_credentials_owner_system ON credentials(owner,system);
CREATE INDEX IF NOT EXISTS idx_credentials_expiry ON credentials(expiry);
