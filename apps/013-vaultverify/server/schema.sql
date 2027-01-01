-- VaultVerify PostgreSQL schema (SQLite fallback uses same tables)
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT,schedule TEXT,retention_days INT,last_success TEXT,owner TEXT,rto_target_min INT,rpo_target_min INT,immutable INT,backup_timestamps TEXT,provenance TEXT,imported_at TEXT,external_key TEXT);
CREATE TABLE IF NOT EXISTS drills(id TEXT PRIMARY KEY,job_id TEXT REFERENCES jobs(id),date TEXT,result TEXT,rto_actual_min INT,rpo_actual_min INT,checksum_ok INT,notes TEXT,created_at TEXT,rpo_source TEXT,backup_point_at TEXT);
-- For databases created before these columns existed:
ALTER TABLE drills ADD COLUMN IF NOT EXISTS created_at TEXT;
ALTER TABLE drills ADD COLUMN IF NOT EXISTS rpo_source TEXT;
ALTER TABLE drills ADD COLUMN IF NOT EXISTS backup_point_at TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS immutable INT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS backup_timestamps TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS provenance TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS imported_at TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS external_key TEXT;
CREATE INDEX IF NOT EXISTS idx_drills_job ON drills(job_id,date DESC,created_at DESC);
