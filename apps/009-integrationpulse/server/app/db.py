"""SQLite storage (stdlib sqlite3) for integrations, checks, incidents."""
from __future__ import annotations

import os
import sqlite3
import time
import uuid
from contextlib import contextmanager

SCHEMA = """
CREATE TABLE IF NOT EXISTS integrations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT 'GET',
    expected INTEGER NOT NULL DEFAULT 200,
    keyword TEXT NOT NULL DEFAULT '',
    timeout_ms INTEGER NOT NULL DEFAULT 8000,
    interval_min INTEGER NOT NULL DEFAULT 5,
    owner TEXT NOT NULL DEFAULT '',
    criticality TEXT NOT NULL DEFAULT 'normal',
    slow_ms INTEGER NOT NULL DEFAULT 2000,
    allow_local INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS checks (
    id TEXT PRIMARY KEY,
    integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    state TEXT NOT NULL,
    latency_ms INTEGER,
    status INTEGER,
    error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_checks_integration_at ON checks(integration_id, at);
CREATE TABLE IF NOT EXISTS incidents (
    id TEXT PRIMARY KEY,
    integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER,
    reason TEXT NOT NULL DEFAULT ''
);
"""

INTEGRATION_FIELDS = [
    "name", "provider", "url", "method", "expected", "keyword", "timeout_ms",
    "interval_min", "owner", "criticality", "slow_ms", "allow_local",
]


def db_path() -> str:
    return os.environ.get("DATABASE_PATH", "integrationpulse.db")


@contextmanager
def connect(path: str | None = None):
    conn = sqlite3.connect(path or db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(path: str | None = None) -> None:
    with connect(path) as conn:
        conn.executescript(SCHEMA)


def _row(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    out = dict(row)
    if "allow_local" in out:
        out["allow_local"] = bool(out["allow_local"])
    return out


def create_integration(data: dict, path: str | None = None) -> dict:
    item = {f: data.get(f) for f in INTEGRATION_FIELDS}
    item["id"] = uuid.uuid4().hex[:12]
    item["created_at"] = int(time.time() * 1000)
    item["allow_local"] = 1 if item.get("allow_local") else 0
    cols = ["id", *INTEGRATION_FIELDS, "created_at"]
    with connect(path) as conn:
        conn.execute(
            f"INSERT INTO integrations ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
            [item[c] for c in cols],
        )
    return get_integration(item["id"], path)


def get_integration(integration_id: str, path: str | None = None) -> dict | None:
    with connect(path) as conn:
        return _row(conn.execute("SELECT * FROM integrations WHERE id=?", (integration_id,)).fetchone())


def list_integrations(path: str | None = None) -> list[dict]:
    with connect(path) as conn:
        return [_row(r) for r in conn.execute("SELECT * FROM integrations ORDER BY created_at")]


def update_integration(integration_id: str, data: dict, path: str | None = None) -> dict | None:
    fields = [f for f in INTEGRATION_FIELDS if f in data]
    if not fields:
        return get_integration(integration_id, path)
    values = [(1 if data[f] else 0) if f == "allow_local" else data[f] for f in fields]
    with connect(path) as conn:
        conn.execute(
            f"UPDATE integrations SET {','.join(f + '=?' for f in fields)} WHERE id=?",
            [*values, integration_id],
        )
    return get_integration(integration_id, path)


def delete_integration(integration_id: str, path: str | None = None) -> bool:
    with connect(path) as conn:
        cur = conn.execute("DELETE FROM integrations WHERE id=?", (integration_id,))
        return cur.rowcount > 0


def record_check(integration_id: str, check: dict, path: str | None = None) -> dict:
    if check.get("state") not in ("up", "degraded", "down", "unknown"):
        raise ValueError(f"invalid check state: {check.get('state')!r}")
    row = {
        "id": uuid.uuid4().hex[:12],
        "integration_id": integration_id,
        "at": check.get("at") or int(time.time() * 1000),
        "state": check["state"],
        "latency_ms": check.get("latency_ms"),
        "status": check.get("status"),
        "error": check.get("error", ""),
    }
    with connect(path) as conn:
        conn.execute(
            "INSERT INTO checks (id,integration_id,at,state,latency_ms,status,error) VALUES (?,?,?,?,?,?,?)",
            [row[c] for c in ("id", "integration_id", "at", "state", "latency_ms", "status", "error")],
        )
        # Keep history bounded like the app (cap 200 per integration).
        conn.execute(
            """DELETE FROM checks WHERE integration_id=? AND id NOT IN
               (SELECT id FROM checks WHERE integration_id=? ORDER BY at DESC LIMIT 200)""",
            (integration_id, integration_id),
        )
    _apply_incident_rules(integration_id, path)
    return row


def history(integration_id: str, limit: int = 200, path: str | None = None) -> list[dict]:
    limit = min(max(limit, 1), 1000)  # LIMIT -1 would mean "all rows"
    with connect(path) as conn:
        rows = conn.execute(
            "SELECT * FROM checks WHERE integration_id=? ORDER BY at DESC LIMIT ?",
            (integration_id, limit),
        ).fetchall()
    return [dict(r) for r in reversed(rows)]


def _apply_incident_rules(integration_id: str, path: str | None = None) -> None:
    """3 consecutive down = DOWN, incident opens at the first fail.
    2 consecutive up closes it at the confirming success.
    Degraded/unknown/429 checks are neutral: they neither advance nor reset
    a streak (mirrors the app's displayState)."""
    checks = history(integration_id, 200, path)
    meaningful = [c for c in checks if c["state"] in ("up", "down")]
    if not meaningful:
        return
    with connect(path) as conn:
        open_inc = conn.execute(
            "SELECT * FROM incidents WHERE integration_id=? AND closed_at IS NULL",
            (integration_id,),
        ).fetchone()
        last = meaningful[-1]
        run = 0
        for c in reversed(meaningful):
            if c["state"] == last["state"]:
                run += 1
            else:
                break
        if last["state"] == "down" and run >= 3 and open_inc is None:
            first_fail = meaningful[-run]
            conn.execute(
                "INSERT INTO incidents (id,integration_id,opened_at,closed_at,reason) VALUES (?,?,?,NULL,?)",
                (uuid.uuid4().hex[:12], integration_id, first_fail["at"],
                 first_fail["error"] or "down"),
            )
        elif last["state"] == "up" and run >= 2 and open_inc is not None:
            conn.execute("UPDATE incidents SET closed_at=? WHERE id=?",
                         (last["at"], open_inc["id"]))


def list_incidents(integration_id: str | None = None, path: str | None = None) -> list[dict]:
    with connect(path) as conn:
        if integration_id:
            rows = conn.execute(
                "SELECT * FROM incidents WHERE integration_id=? ORDER BY opened_at DESC",
                (integration_id,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM incidents ORDER BY opened_at DESC").fetchall()
    return [dict(r) for r in rows]


def uptime(integration_id: str, hours: float = 24, path: str | None = None) -> dict:
    """Time-weighted uptime with coverage, mirroring the app's weightedUptime."""
    now = int(time.time() * 1000)
    since = now - int(hours * 3600 * 1000)
    checks = [c for c in history(integration_id, 1000, path) if c["at"] >= since]
    item = get_integration(integration_id, path)
    interval_ms = (item["interval_min"] if item else 5) * 60_000
    up = total = 0
    for i, c in enumerate(checks):
        if c["state"] == "unknown" or c["status"] == 429:
            continue  # excluded, and its minutes credit nobody
        nxt = checks[i + 1]["at"] if i + 1 < len(checks) else now
        end = min(now, nxt, c["at"] + 2 * interval_ms)
        dur = max(0, end - c["at"])
        total += dur
        if c["state"] == "up":
            up += dur
    return {
        "integration_id": integration_id,
        "hours": hours,
        "uptime_pct": round(1000 * up / total) / 10 if total else None,
        "coverage_pct": min(100, round(100 * total / max(1, now - since))),
        "checks": sum(1 for c in checks if c["state"] != "unknown" and c["status"] != 429),
    }
