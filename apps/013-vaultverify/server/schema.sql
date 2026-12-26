-- VaultVerify PostgreSQL schema (SQLite fallback uses same tables)
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT,schedule TEXT,retention_days INT,last_success TEXT,owner TEXT,rto_target_min INT,rpo_target_min INT);
CREATE TABLE IF NOT EXISTS drills(id TEXT PRIMARY KEY,job_id TEXT REFERENCES jobs(id),date TEXT,result TEXT,rto_actual_min INT,rpo_actual_min INT,checksum_ok INT,notes TEXT,created_at TEXT);
-- For databases created before created_at existed (same-day drill ordering):
ALTER TABLE drills ADD COLUMN IF NOT EXISTS created_at TEXT;
CREATE INDEX IF NOT EXISTS idx_drills_job ON drills(job_id,date DESC,created_at DESC);
