-- SurfaceLedger server schema (PostgreSQL).
-- Snapshot model: every scan is a snapshot; diffs compare consecutive scans
-- of the same domain. asset_state carries the 2-miss grace across scans.

CREATE TABLE IF NOT EXISTS scans (
    id          BIGSERIAL PRIMARY KEY,
    domain      TEXT NOT NULL,
    attested    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    risk_score  INTEGER NOT NULL,
    counts      JSONB NOT NULL DEFAULT '{}'::jsonb,
    dns         JSONB NOT NULL DEFAULT '{}'::jsonb,
    rdap        JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_scans_domain_created
    ON scans (domain, created_at DESC);

CREATE TABLE IF NOT EXISTS scan_assets (
    scan_id       BIGINT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
    host          TEXT NOT NULL,
    first_seen    TEXT,
    last_seen     TEXT,
    cert_not_after TEXT,
    issuer        TEXT,
    wildcard      BOOLEAN NOT NULL DEFAULT FALSE,
    a_records     JSONB NOT NULL DEFAULT '[]'::jsonb,
    cname         TEXT NOT NULL DEFAULT '',
    dangling      JSONB,
    PRIMARY KEY (scan_id, host)
);

CREATE TABLE IF NOT EXISTS findings (
    id         BIGSERIAL PRIMARY KEY,
    scan_id    BIGINT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
    severity   TEXT NOT NULL CHECK (severity IN ('high','medium','low','info')),
    kind       TEXT NOT NULL,
    host       TEXT,
    title      TEXT NOT NULL,
    detail     TEXT NOT NULL,
    suppressed BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_findings_scan_severity
    ON findings (scan_id, severity);

-- Cross-scan asset state: misses implements the 2-miss grace before "gone".
CREATE TABLE IF NOT EXISTS asset_state (
    domain     TEXT NOT NULL,
    host       TEXT NOT NULL,
    first_seen TEXT,
    last_seen  TEXT,
    misses     INTEGER NOT NULL DEFAULT 0,
    state      TEXT NOT NULL DEFAULT 'present'
               CHECK (state IN ('present','missing-once','gone')),
    PRIMARY KEY (domain, host)
);
