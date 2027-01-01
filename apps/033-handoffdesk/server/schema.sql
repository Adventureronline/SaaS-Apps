-- HandoffDesk PostgreSQL schema (SQLite fallback uses same table via app/db.py)
-- Counts only: shift contents are never stored server-side.
CREATE TABLE IF NOT EXISTS analysis_log(
  id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT now(),
  open_items INTEGER NOT NULL, critical_flags INTEGER NOT NULL, total_flags INTEGER NOT NULL);
-- Completeness/draft computed by app/main.py mirroring the app:
-- open sev1/sev2 without next action/owner = critical; unknown stays unknown.
