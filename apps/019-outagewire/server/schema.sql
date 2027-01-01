-- OutageWire PostgreSQL schema (SQLite fallback auto-created by server/app/db.py)
CREATE TABLE IF NOT EXISTS dependencies(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, status_url TEXT NOT NULL,
  features TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT 'Platform',
  criticality TEXT NOT NULL DEFAULT 'high',
  component_name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS checks(
  id SERIAL PRIMARY KEY, dep_id TEXT NOT NULL REFERENCES dependencies(id),
  at BIGINT NOT NULL, indicator TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER, error TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '', components_json TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS checks_dep_at ON checks(dep_id, at DESC);
CREATE TABLE IF NOT EXISTS incidents(
  id TEXT PRIMARY KEY, dep_id TEXT NOT NULL REFERENCES dependencies(id),
  title TEXT NOT NULL, started_at BIGINT NOT NULL, resolved_at BIGINT,
  impact TEXT NOT NULL DEFAULT 'major', note TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '', checked_at BIGINT);
-- Impact map: latest check per dependency, features hit
-- SELECT d.name, d.features, c.indicator FROM dependencies d
-- JOIN LATERAL (SELECT * FROM checks WHERE dep_id=d.id ORDER BY at DESC LIMIT 1) c ON true
-- WHERE c.indicator IN ('minor','major','critical','maintenance');
CREATE INDEX IF NOT EXISTS incidents_dep_external ON incidents(dep_id, external_id);
-- v0.3.0: summary.json components + incidents.json history (deduped by
-- external_id), provenance source_url/checked_at, time-weighted uptime and
-- valid-only MTTR computed in app/main.py (/metrics).
