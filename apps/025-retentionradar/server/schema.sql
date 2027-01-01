-- RetentionRadar PostgreSQL schema (SQLite fallback used when DATABASE_URL unset)
-- retention_days / records are NULL when unknown -- never stored as 0.
CREATE TABLE IF NOT EXISTS record_sets(
  id TEXT PRIMARY KEY, system TEXT NOT NULL, category TEXT NOT NULL, owner TEXT,
  legal_basis TEXT, collected_date DATE, retention_days INTEGER CHECK (retention_days >= 0),
  records BIGINT, sensitivity TEXT DEFAULT 'unknown',
  legal_hold BOOLEAN DEFAULT FALSE, hold_reason TEXT, hold_since DATE,
  disposed BOOLEAN DEFAULT FALSE,
  sample BOOLEAN DEFAULT FALSE, source TEXT, checked_at DATE,
  delete_by DATE GENERATED ALWAYS AS (collected_date + retention_days) STORED,
  CHECK (NOT legal_hold OR hold_reason IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_record_sets_delete_by ON record_sets(delete_by);
CREATE INDEX IF NOT EXISTS idx_record_sets_hold ON record_sets(legal_hold) WHERE legal_hold;
CREATE TABLE IF NOT EXISTS disposals(
  id TEXT PRIMARY KEY, record_id TEXT REFERENCES record_sets(id), disposed_on DATE,
  method TEXT NOT NULL, actor TEXT NOT NULL, records_destroyed BIGINT,
  certificate TEXT, note TEXT,
  sample BOOLEAN DEFAULT FALSE, source TEXT, checked_at DATE);
