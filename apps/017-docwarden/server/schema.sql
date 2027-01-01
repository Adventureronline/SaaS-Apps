CREATE TABLE IF NOT EXISTS documents(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'AI Policy',
 system TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', approver TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'draft', framework TEXT NOT NULL DEFAULT 'EU AI Act',
 control TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '', expiry DATE,
 version TEXT NOT NULL DEFAULT '', "supersedesId" TEXT NOT NULL DEFAULT '',
 "riskClass" TEXT NOT NULL DEFAULT 'unknown', source TEXT NOT NULL DEFAULT '',
 "checkedAt" TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '');
ALTER TABLE documents ADD COLUMN IF NOT EXISTS version TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS "supersedesId" TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS "riskClass" TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS "checkedAt" TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS documents_system_idx ON documents(system);
CREATE INDEX IF NOT EXISTS documents_expiry_idx ON documents(expiry);
-- Expired approved documents:
-- SELECT title, system, expiry FROM documents WHERE status='approved' AND expiry < CURRENT_DATE;
