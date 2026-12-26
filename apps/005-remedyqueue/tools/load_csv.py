#!/usr/bin/env python3
"""Load a scanner CSV export into the RemedyQueue SQLite schema.

Usage:
    python tools/load_csv.py findings.csv remedyqueue.db

CSV columns (tolerant headers, case-insensitive): cve, asset/host, severity,
cvss, epss, kev, owner, status, discovered, due. Dedupe on CVE+asset
(INSERT OR IGNORE), same rule as the app's CSV import. Stdlib only.
"""
import csv
import sqlite3
import sys
from pathlib import Path

SCHEMA = Path(__file__).resolve().parent.parent / "db" / "schema.sqlite.sql"
ALIASES = {
    "cve": "cve_id", "cve_id": "cve_id", "vulnerability": "cve_id",
    "asset": "asset", "host": "asset", "hostname": "asset",
    "severity": "severity", "cvss": "cvss", "epss": "epss",
    "kev": "kev", "known_exploited": "kev", "owner": "owner",
    "status": "status", "discovered": "discovered_on",
    "discovered_on": "discovered_on", "due": "due_on", "due_on": "due_on",
    "title": "title",
}


def _num(value, cast):
    try:
        return cast(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def load(csv_path: str, db_path: str) -> dict:
    conn = sqlite3.connect(db_path)
    conn.executescript(SCHEMA.read_text())
    inserted = skipped = 0
    with open(csv_path, newline="", encoding="utf-8-sig") as fh:
        for raw in csv.DictReader(fh):
            row = {ALIASES[k.strip().lower()]: (v.strip() if isinstance(v, str) else v)
                   for k, v in raw.items() if k and k.strip().lower() in ALIASES}
            if not row.get("cve_id") or not row.get("asset"):
                skipped += 1
                continue
            conn.execute("INSERT OR IGNORE INTO assets(name) VALUES (?)", (row["asset"],))
            asset_id = conn.execute(
                "SELECT id FROM assets WHERE name=?", (row["asset"],)).fetchone()[0]
            cur = conn.execute(
                """INSERT OR IGNORE INTO findings
                   (cve_id,title,asset_id,severity,cvss,epss,kev,owner,status,
                    discovered_on,due_on)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (row["cve_id"], row.get("title"), asset_id,
                 (row.get("severity") or "").lower() or None,
                 _num(row.get("cvss"), float), _num(row.get("epss"), float),
                 1 if str(row.get("kev", "")).lower() in ("1", "true", "yes") else 0,
                 row.get("owner") or None,
                 (row.get("status") or "open").lower(),
                 row.get("discovered_on") or "1970-01-01",
                 row.get("due_on") or None))
            inserted += cur.rowcount
            skipped += 1 - cur.rowcount
    conn.commit()
    conn.close()
    return {"inserted": inserted, "skipped_or_duplicate": skipped}


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    print(load(sys.argv[1], sys.argv[2]))
