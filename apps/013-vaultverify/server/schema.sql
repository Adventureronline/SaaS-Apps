-- VaultVerify PostgreSQL schema (SQLite fallback uses same tables)
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT,schedule TEXT,retention_days INT,last_success TEXT,owner TEXT,rto_target_min INT,rpo_target_min INT);
CREATE TABLE IF NOT EXISTS drills(id TEXT PRIMARY KEY,job_id TEXT REFERENCES jobs(id),date TEXT,result TEXT,rto_actual_min INT,rpo_actual_min INT,checksum_ok INT,notes TEXT);
CREATE INDEX IF NOT EXISTS idx_drills_job ON drills(job_id,date DESC);
