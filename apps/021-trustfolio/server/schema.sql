-- TrustFolio PostgreSQL schema (SQLite fallback auto-created by server/app/db.py)
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft', evidence_url TEXT NOT NULL DEFAULT '',
  expires TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS items_kind_status ON items(kind, status);
-- Publishable only: published and not expired
-- SELECT * FROM items WHERE status='published' AND (expires='' OR expires >= CURRENT_DATE::text);
