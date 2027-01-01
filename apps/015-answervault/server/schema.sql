CREATE TABLE IF NOT EXISTS answers(id TEXT PRIMARY KEY,topic TEXT,question TEXT,answer TEXT,evidence TEXT,owner TEXT,approved_by TEXT,approved_at TEXT,expires_at TEXT,keywords TEXT,source TEXT,imported_at TEXT,history TEXT);
CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,text TEXT,section TEXT,status TEXT,answer_id TEXT REFERENCES answers(id),confidence INTEGER DEFAULT 0,gap_reason TEXT,matched_terms TEXT,assignee TEXT,deadline TEXT,source TEXT,imported_at TEXT);
CREATE INDEX IF NOT EXISTS idx_answers_expiry ON answers(expires_at);
-- gaps: SELECT * FROM questions WHERE status='gap';
-- stale: explicit expiry past, OR no expiry and approved_at + 365 days (default
--        review policy) past, OR freshness unknown (no expiry, no approved_at).
-- overdue: SELECT * FROM questions WHERE deadline < CURRENT_DATE::text AND status != 'approved';
