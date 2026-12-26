"""Storage: PostgreSQL in production (DATABASE_URL), SQLite fallback locally.

Same tables as schema.sql; JSON columns are JSONB on Postgres, TEXT on SQLite.
"""
from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
    attested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
    risk_score INTEGER NOT NULL, counts TEXT NOT NULL DEFAULT '{}',
    dns TEXT NOT NULL DEFAULT '{}', rdap TEXT NOT NULL DEFAULT '{}',
    source_note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS scan_assets (
    scan_id INTEGER NOT NULL, host TEXT NOT NULL, first_seen TEXT,
    last_seen TEXT, cert_not_after TEXT, issuer TEXT,
    wildcard INTEGER NOT NULL DEFAULT 0, a_records TEXT NOT NULL DEFAULT '[]',
    cname TEXT NOT NULL DEFAULT '', dangling TEXT,
    PRIMARY KEY (scan_id, host));
CREATE TABLE IF NOT EXISTS findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, scan_id INTEGER NOT NULL,
    severity TEXT NOT NULL, kind TEXT NOT NULL, host TEXT,
    title TEXT NOT NULL, detail TEXT NOT NULL,
    suppressed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS asset_state (
    domain TEXT NOT NULL, host TEXT NOT NULL, first_seen TEXT, last_seen TEXT,
    misses INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'present',
    PRIMARY KEY (domain, host));
"""


class Store:
    def __init__(self, database_url: str | None = None, sqlite_path: str | None = None):
        self.url = database_url or os.environ.get("DATABASE_URL", "")
        self.is_pg = self.url.startswith(("postgres://", "postgresql://"))
        self.ph = "%s" if self.is_pg else "?"
        if self.is_pg:
            import psycopg  # installed in the Docker image (requirements.txt)
            self.conn = psycopg.connect(self.url, autocommit=True)
            schema = open(os.path.join(os.path.dirname(__file__), "..", "schema.sql")).read()
            with self.conn.cursor() as cur:
                cur.execute(schema)
        else:
            path = sqlite_path or os.environ.get("DATABASE_PATH", "surfaceledger.db")
            self.conn = sqlite3.connect(path, check_same_thread=False)
            self.conn.row_factory = sqlite3.Row
            self.conn.executescript(SQLITE_SCHEMA)
            self.conn.commit()

    # -- tiny helpers -------------------------------------------------------
    def _exec(self, sql: str, params: tuple = ()):
        if self.is_pg:
            cur = self.conn.cursor()
            cur.execute(sql, params)
            return cur
        cur = self.conn.execute(sql, params)
        self.conn.commit()
        return cur

    def _rows(self, sql: str, params: tuple = ()) -> list[dict]:
        cur = self._exec(sql, params)
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]

    @staticmethod
    def _j(value) -> str:
        return json.dumps(value)

    @staticmethod
    def _loads(value):
        return json.loads(value) if isinstance(value, str) else value

    # -- scans --------------------------------------------------------------
    def previous_hosts(self, domain: str) -> list[str]:
        rows = self._rows(
            f"SELECT id FROM scans WHERE domain={self.ph} ORDER BY id DESC LIMIT 1",
            (domain,))
        if not rows:
            return []
        assets = self._rows(
            f"SELECT host FROM scan_assets WHERE scan_id={self.ph}", (rows[0]["id"],))
        return sorted(a["host"] for a in assets)

    def update_asset_state(self, domain: str, present: list[str],
                           first_last: dict[str, dict]) -> dict:
        """Apply 2-miss grace; returns {missing_once: [...], gone: [...]}."""
        now = datetime.now(timezone.utc).isoformat()
        existing = {r["host"]: r for r in self._rows(
            f"SELECT * FROM asset_state WHERE domain={self.ph}", (domain,))}
        missing_once, gone = [], []
        for host in present:
            meta = first_last.get(host, {})
            if host in existing:
                self._exec(
                    f"UPDATE asset_state SET misses=0, state='present', last_seen={self.ph} "
                    f"WHERE domain={self.ph} AND host={self.ph}",
                    (meta.get("last_seen") or now, domain, host))
            else:
                self._exec(
                    f"INSERT INTO asset_state (domain,host,first_seen,last_seen,misses,state) "
                    f"VALUES ({self.ph},{self.ph},{self.ph},{self.ph},0,'present')",
                    (domain, host, meta.get("first_seen") or now,
                     meta.get("last_seen") or now))
        for host, row in existing.items():
            if host in present or row["state"] == "gone":
                continue
            misses = row["misses"] + 1
            state = "gone" if misses >= 2 else "missing-once"
            self._exec(
                f"UPDATE asset_state SET misses={self.ph}, state={self.ph} "
                f"WHERE domain={self.ph} AND host={self.ph}",
                (misses, state, domain, host))
            (gone if state == "gone" else missing_once).append(host)
        return {"missing_once": sorted(missing_once), "gone": sorted(gone)}

    def save_scan(self, domain: str, attested: bool, risk: dict, dns: dict,
                  rdap: dict, source_note: str, assets: list[dict],
                  findings: list[dict]) -> int:
        now = datetime.now(timezone.utc).isoformat()
        if self.is_pg:
            cur = self._exec(
                "INSERT INTO scans (domain,attested,risk_score,counts,dns,rdap,source_note) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING id",
                (domain, attested, risk["score"], self._j(risk["counts"]),
                 self._j(dns), self._j(rdap), source_note))
            scan_id = cur.fetchone()[0]
        else:
            cur = self._exec(
                "INSERT INTO scans (domain,attested,created_at,risk_score,counts,dns,rdap,"
                "source_note) VALUES (?,?,?,?,?,?,?,?)",
                (domain, int(attested), now, risk["score"], self._j(risk["counts"]),
                 self._j(dns), self._j(rdap), source_note))
            scan_id = cur.lastrowid
        for a in assets:
            self._exec(
                f"INSERT INTO scan_assets (scan_id,host,first_seen,last_seen,cert_not_after,"
                f"issuer,wildcard,a_records,cname,dangling) VALUES "
                f"({','.join([self.ph] * 10)})",
                (scan_id, a["host"], a.get("first_seen"), a.get("last_seen"),
                 a.get("cert_not_after"), a.get("issuer"),
                 bool(a.get("wildcard")) if self.is_pg else int(bool(a.get("wildcard"))),
                 self._j(a.get("a") or []), a.get("cname") or "",
                 self._j(a["dangling"]) if a.get("dangling") else None))
        for f in findings:
            self._exec(
                f"INSERT INTO findings (scan_id,severity,kind,host,title,detail) "
                f"VALUES ({','.join([self.ph] * 6)})",
                (scan_id, f["severity"], f["kind"], f.get("host"),
                 f["title"], f["detail"]))
        return scan_id

    def get_scan(self, scan_id: int) -> dict | None:
        rows = self._rows(f"SELECT * FROM scans WHERE id={self.ph}", (scan_id,))
        if not rows:
            return None
        scan = rows[0]
        for key in ("counts", "dns", "rdap"):
            scan[key] = self._loads(scan[key])
        scan["created_at"] = str(scan["created_at"])
        scan["assets"] = self._rows(
            f"SELECT * FROM scan_assets WHERE scan_id={self.ph} ORDER BY host", (scan_id,))
        for a in scan["assets"]:
            a["a_records"] = self._loads(a["a_records"])
            a["dangling"] = self._loads(a["dangling"]) if a["dangling"] else None
            a["wildcard"] = bool(a["wildcard"])
        scan["findings"] = self._rows(
            f"SELECT severity,kind,host,title,detail,suppressed FROM findings "
            f"WHERE scan_id={self.ph} ORDER BY id", (scan_id,))
        for f in scan["findings"]:
            f["suppressed"] = bool(f["suppressed"])
        return scan

    def list_scans(self, domain: str | None = None) -> list[dict]:
        if domain:
            rows = self._rows(
                f"SELECT id,domain,created_at,risk_score,counts,source_note FROM scans "
                f"WHERE domain={self.ph} ORDER BY id DESC", (domain,))
        else:
            rows = self._rows(
                "SELECT id,domain,created_at,risk_score,counts,source_note "
                "FROM scans ORDER BY id DESC")
        for r in rows:
            r["counts"] = self._loads(r["counts"])
            r["created_at"] = str(r["created_at"])
        return rows

    def snapshots(self, domain: str) -> list[dict]:
        """Snapshot history for a domain, oldest first, with host lists."""
        out = []
        for scan in reversed(self.list_scans(domain)):
            hosts = [a["host"] for a in self._rows(
                f"SELECT host FROM scan_assets WHERE scan_id={self.ph} ORDER BY host",
                (scan["id"],))]
            out.append({**scan, "hosts": hosts})
        return out
