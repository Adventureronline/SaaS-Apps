"""SQLite storage for deliveries and replay attempts (stdlib sqlite3).

DATABASE_PATH env var, default ./deadletterdesk.db. Credential headers are
redacted before storage (see logic.redact_headers); signing secrets are
never accepted by the storage layer at all.
"""
from __future__ import annotations

import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone

from .logic import classify, duplicate_risk, payload_sha256, redact_headers

SCHEMA = """
CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    event_type TEXT NOT NULL,
    target_url TEXT NOT NULL,
    payload TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL,
    headers_json TEXT NOT NULL DEFAULT '{}',
    last_status INTEGER,
    last_error TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'inbox',
    claimed_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(target_url, payload_sha256)
);
CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT NOT NULL REFERENCES deliveries(id),
    at TEXT NOT NULL,
    status INTEGER,
    latency_ms INTEGER,
    note TEXT NOT NULL DEFAULT ''
);
"""


def db_path() -> str:
    return os.environ.get("DATABASE_PATH", "deadletterdesk.db")


def connect(path: str | None = None) -> sqlite3.Connection:
    # API + worker share one SQLite file: wait on locks instead of erroring.
    conn = sqlite3.connect(path or db_path(), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def init_db(path: str | None = None) -> None:
    with connect(path) as conn:
        conn.executescript(SCHEMA)
        cols = {r[1] for r in conn.execute("PRAGMA table_info(deliveries)")}
        if "claimed_at" not in cols:  # migrate pre-claim databases
            conn.execute("ALTER TABLE deliveries ADD COLUMN claimed_at TEXT")
        try:
            conn.execute("PRAGMA journal_mode = WAL")
        except sqlite3.Error:
            pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _row_to_delivery(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    headers = json.loads(row["headers_json"])
    attempts = [dict(a) for a in conn.execute(
        "SELECT at, status, latency_ms, note FROM attempts WHERE delivery_id=? ORDER BY id",
        (row["id"],))]
    return {
        "id": row["id"], "source": row["source"], "event_type": row["event_type"],
        "target_url": row["target_url"], "payload": row["payload"],
        "payload_sha256": row["payload_sha256"], "headers": headers,
        "last_status": row["last_status"], "last_error": row["last_error"],
        "state": row["state"], "created_at": row["created_at"],
        "classification": classify(row["last_status"], row["last_error"]),
        "duplicate_risk": duplicate_risk(row["state"], row["last_status"],
                                         row["last_error"], headers, row["payload"]),
        "attempts": attempts,
    }


def create_delivery(path: str | None, *, source: str, event_type: str, target_url: str,
                    payload: str, headers: dict, last_status: int | None,
                    last_error: str) -> tuple[dict, bool]:
    """Insert, or return the existing row for same target+payload. (delivery, created)"""
    sha = payload_sha256(payload)
    with connect(path) as conn:
        existing = conn.execute(
            "SELECT * FROM deliveries WHERE target_url=? AND payload_sha256=?",
            (target_url, sha)).fetchone()
        if existing:
            return _row_to_delivery(conn, existing), False
        delivery_id = uuid.uuid4().hex[:12]
        try:
            conn.execute(
                "INSERT INTO deliveries (id, source, event_type, target_url, payload,"
                " payload_sha256, headers_json, last_status, last_error, state, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,'inbox',?)",
                (delivery_id, source, event_type, target_url, payload, sha,
                 json.dumps(redact_headers(headers)), last_status, last_error, _now()))
        except sqlite3.IntegrityError:  # concurrent intake of same target+payload
            row = conn.execute(
                "SELECT * FROM deliveries WHERE target_url=? AND payload_sha256=?",
                (target_url, sha)).fetchone()
            return _row_to_delivery(conn, row), False
        if last_status is not None or last_error:
            conn.execute(
                "INSERT INTO attempts (delivery_id, at, status, latency_ms, note)"
                " VALUES (?,?,?,NULL,'original failure (intake)')",
                (delivery_id, _now(), last_status))
        row = conn.execute("SELECT * FROM deliveries WHERE id=?", (delivery_id,)).fetchone()
        return _row_to_delivery(conn, row), True


def get_delivery(path: str | None, delivery_id: str) -> dict | None:
    with connect(path) as conn:
        row = conn.execute("SELECT * FROM deliveries WHERE id=?", (delivery_id,)).fetchone()
        return _row_to_delivery(conn, row) if row else None


def list_deliveries(path: str | None, state: str | None = None) -> list[dict]:
    with connect(path) as conn:
        if state:
            rows = conn.execute("SELECT * FROM deliveries WHERE state=? ORDER BY created_at",
                                (state,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM deliveries ORDER BY created_at").fetchall()
        return [_row_to_delivery(conn, r) for r in rows]


def record_attempt(path: str | None, delivery_id: str, *, status: int | None,
                   latency_ms: int | None, note: str, max_failures: int = 5) -> dict:
    """Append a replay attempt; update state: 2xx delivered, >=max_failures
    failed replays dead-letter (3xx counts — a redirect never accepted the
    payload), otherwise 'ready' with the new last status."""
    with connect(path) as conn:
        conn.execute(
            "INSERT INTO attempts (delivery_id, at, status, latency_ms, note) VALUES (?,?,?,?,?)",
            (delivery_id, _now(), status, latency_ms, note))
        # The intake row records the original failure; the shelf rule counts
        # failed *replays*, so 5 replay failures are needed, not 4 + intake.
        failures = conn.execute(
            "SELECT COUNT(*) AS n FROM attempts WHERE delivery_id=?"
            " AND (status IS NULL OR status < 200 OR status >= 300)"
            " AND note != 'original failure (intake)'", (delivery_id,)).fetchone()["n"]
        if status is not None and 200 <= status < 300:
            state = "delivered"
        elif failures >= max_failures:
            state = "dead-letter"
        else:
            state = "ready"
        conn.execute(
            "UPDATE deliveries SET state=?, last_status=?, last_error=?,"
            " claimed_at=NULL WHERE id=?",
            (state, status, "" if status is not None else note, delivery_id))
        row = conn.execute("SELECT * FROM deliveries WHERE id=?", (delivery_id,)).fetchone()
        return _row_to_delivery(conn, row)


def claim_delivery(path: str | None, delivery_id: str, stale_sec: int = 120) -> bool:
    """Atomically claim a delivery for one replay so the API and the queue
    worker cannot double-send the same parcel. A claim older than stale_sec
    (crashed sender) may be taken over. Returns False if already claimed or
    already delivered."""
    from datetime import timedelta
    now = datetime.now(timezone.utc)
    stale_before = (now - timedelta(seconds=stale_sec)).isoformat()
    with connect(path) as conn:
        cur = conn.execute(
            "UPDATE deliveries SET claimed_at=? WHERE id=? AND state != 'delivered'"
            " AND (claimed_at IS NULL OR claimed_at < ?)",
            (now.isoformat(), delivery_id, stale_before))
        return cur.rowcount == 1


def release_claim(path: str | None, delivery_id: str) -> None:
    with connect(path) as conn:
        conn.execute("UPDATE deliveries SET claimed_at=NULL WHERE id=?", (delivery_id,))
