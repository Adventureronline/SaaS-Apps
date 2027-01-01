-- GrantScope PostgreSQL schema (SQLite fallback used when DATABASE_URL unset)
CREATE TABLE IF NOT EXISTS iam_events(
  id BIGSERIAL PRIMARY KEY, provider TEXT NOT NULL, event_time TIMESTAMPTZ,
  actor TEXT, action TEXT NOT NULL, target TEXT, detail JSONB,
  source TEXT, imported_at TIMESTAMPTZ DEFAULT now(), dedupe_key TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS idx_iam_events_actor ON iam_events(actor);
CREATE INDEX IF NOT EXISTS idx_iam_events_action ON iam_events(action);
CREATE TABLE IF NOT EXISTS grant_snapshots(
  id BIGSERIAL PRIMARY KEY, label TEXT, principal TEXT NOT NULL, role TEXT NOT NULL,
  last_active DATE, source TEXT, imported_at TIMESTAMPTZ DEFAULT now());
