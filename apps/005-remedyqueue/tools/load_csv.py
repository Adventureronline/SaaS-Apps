#!/usr/bin/env python3
"""Load a scanner CSV export into the RemedyQueue SQLite schema.

Usage:
    python tools/load_csv.py findings.csv remedyqueue.db

CSV columns (tolerant headers, case-insensitive): cve, title, asset/host,
severity, cvss, epss, kev, exposure, importance, owner, status, discovered,
due, fix, sample. Dedupe on CVE+asset (INSERT OR IGNORE), same rule as the
app's CSV import. Invalid values never crash the load and never get
invented: a severity word alone does not fabricate a CVSS score, an
unreadable/future discovered date falls back to today, out-of-range
numbers become NULL. Each such row is counted under "warnings".
Stdlib only.
"""
import csv
import re
import sqlite3
import sys
from datetime import date
from pathlib import Path

SCHEMA = Path(__file__).resolve().parent.parent / "db" / "schema.sqlite.sql"
ALIASES = {
    "cve": "cve_id", "cve_id": "cve_id", "cveid": "cve_id",
    "vulnerability": "cve_id",
    "asset": "asset", "host": "asset", "hostname": "asset", "target": "asset",
    "severity": "severity", "cvss": "cvss", "epss": "epss",
    "kev": "kev", "known_exploited": "kev", "owner": "owner",
    "status": "status", "discovered": "discovered_on",
    "discovered_on": "discovered_on", "first_seen": "discovered_on",
    "firstseen": "discovered_on",
    "due": "due_on", "due_on": "due_on", "due_date": "due_on",
    "title": "title", "exposure": "exposure", "importance": "importance",
    "fix": "fix", "sample": "is_sample",
}
CVE_RE = re.compile(r"CVE-\d{4}-\d{4,}")
STATUSES = {
    "new", "triaged", "in-progress", "fixed", "verified",
    "risk-accepted", "false-positive",
}
STATUS_MAP = {"open": "new", "closed": "fixed", "resolved": "fixed",
              "accepted": "risk-accepted", "in_progress": "in-progress",
              "false_positive": "false-positive"}
SEVERITIES = {"critical", "high", "medium", "low", "none", "unknown"}
# columns added after the first schema version; migrated in-place
NEW_COLUMNS = {
    "kev_due_on": "TEXT", "exposure": "TEXT", "importance": "TEXT",
    "fix": "TEXT", "evidence": "TEXT", "source": "TEXT",
    "is_sample": "INTEGER NOT NULL DEFAULT 0",
}


def _num(value, lo, hi):
    """Strict number in [lo, hi], else None (never a guessed value)."""
    if value in (None, "") or not re.fullmatch(r"-?\d+(\.\d+)?", str(value)):
        return None
    n = float(value)
    return n if lo <= n <= hi else None


def _date(value, today):
    """Valid ISO date not in the future, else (today, warned)."""
    try:
        d = date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return today, bool(value)
    return (today, True) if d > today else (d, False)


def _migrate(conn):
    cols = {r[1] for r in conn.execute("PRAGMA table_info(findings)")}
    for name, decl in NEW_COLUMNS.items():
        if name not in cols:
            conn.execute(f"ALTER TABLE findings ADD COLUMN {name} {decl}")


def load(csv_path: str, db_path: str, today: date | None = None) -> dict:
    today = today or date.today()
    conn = sqlite3.connect(db_path)
    try:
        conn.executescript(SCHEMA.read_text())
        _migrate(conn)
        inserted = skipped = warnings = 0
        with open(csv_path, newline="", encoding="utf-8-sig") as fh:
            for raw in csv.DictReader(fh):
                row = {ALIASES[k.strip().lower()]:
                       (v.strip() if isinstance(v, str) else v)
                       for k, v in raw.items()
                       if k and k.strip().lower() in ALIASES}
                warn = False
                m = CVE_RE.search((row.get("cve_id") or "").upper())
                cve = m.group(0) if m else ""
                if row.get("cve_id") and not cve:
                    warn = True  # not a CVE ID; title-only finding
                if (not cve and not row.get("title")) or not row.get("asset"):
                    skipped += 1
                    continue
                cvss = _num(row.get("cvss"), 0, 10)
                if row.get("cvss") and cvss is None:
                    warn = True
                epss = _num(row.get("epss"), 0, 1)
                if row.get("epss") and epss is None:
                    warn = True
                severity = (row.get("severity") or "").lower() or None
                if severity and severity not in SEVERITIES:
                    severity, warn = None, True
                if severity is None and cvss is not None:
                    severity = ("critical" if cvss >= 9 else "high" if cvss >= 7
                                else "medium" if cvss >= 4
                                else "low" if cvss > 0 else "none")
                status_raw = (row.get("status") or "new").lower().replace(" ", "-")
                status = STATUS_MAP.get(status_raw, status_raw)
                if status not in STATUSES:
                    status, warn = "new", True
                exposure = (row.get("exposure") or "").lower() or None
                if exposure and exposure not in ("internet", "internal", "isolated"):
                    exposure, warn = None, True
                importance = (row.get("importance") or "").lower() or None
                if importance and importance not in ("critical", "high", "normal"):
                    importance, warn = None, True
                discovered, w = _date(row.get("discovered_on"), today)
                warn = warn or w
                due = None
                if row.get("due_on"):
                    try:
                        due = date.fromisoformat(str(row["due_on"])[:10]).isoformat()
                    except ValueError:
                        warn = True
                conn.execute(
                    "INSERT OR IGNORE INTO assets(name, exposure) VALUES (?,?)",
                    (row["asset"], exposure or "internal"))
                asset_id = conn.execute(
                    "SELECT id FROM assets WHERE name=?",
                    (row["asset"],)).fetchone()[0]
                cur = conn.execute(
                    """INSERT OR IGNORE INTO findings
                       (cve_id,title,asset_id,severity,cvss,epss,kev,exposure,
                        importance,owner,status,discovered_on,due_on,fix,
                        source,is_sample)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (cve, row.get("title"), asset_id, severity, cvss, epss,
                     1 if str(row.get("kev", "")).lower() in ("1", "true", "yes") else 0,
                     exposure, importance, row.get("owner") or None, status,
                     discovered.isoformat(), due, row.get("fix"),
                     "CSV import (tools/load_csv.py)",
                     1 if str(row.get("is_sample", "")).lower() in ("1", "true", "yes") else 0))
                inserted += cur.rowcount
                skipped += 1 - cur.rowcount
                warnings += 1 if warn and cur.rowcount else 0
        conn.commit()
        return {"inserted": inserted, "skipped_or_duplicate": skipped,
                "warnings": warnings}
    finally:
        conn.close()


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    print(load(sys.argv[1], sys.argv[2]))
