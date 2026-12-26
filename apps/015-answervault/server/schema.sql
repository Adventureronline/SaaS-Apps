CREATE TABLE IF NOT EXISTS answers(id TEXT PRIMARY KEY,topic TEXT,question TEXT,answer TEXT,evidence TEXT,owner TEXT,approved_by TEXT,approved_at TEXT,expires_at TEXT,keywords TEXT);
CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,text TEXT,section TEXT,status TEXT,answer_id TEXT REFERENCES answers(id),confidence INTEGER DEFAULT 0,gap_reason TEXT,matched_terms TEXT);
CREATE INDEX IF NOT EXISTS idx_answers_expiry ON answers(expires_at);
-- gaps: SELECT * FROM questions WHERE status='gap';
-- stale: SELECT * FROM answers WHERE expires_at < CURRENT_DATE::text;
