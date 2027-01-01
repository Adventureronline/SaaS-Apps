import json
import os
import re
import sqlite3
import uuid
from datetime import date

URL = os.environ.get("DATABASE_URL", "sqlite:///:memory:")
_pg = URL.startswith("postgres")
COLS = ["id", "app", "email", "name", "role", "admin", "mfa", "external",
        "employment", "last_login", "last_login_known", "review", "sample",
        "source", "imported_at", "exception_reason", "exception_until",
        "leaver_match", "termination_date"]
LEAVER_COLS = ["id", "email", "name", "termination_date", "source", "imported_at"]
DATE_COLS = {"last_login", "imported_at", "exception_until", "termination_date"}
TEXT_COLS = {"name", "role", "source", "exception_reason", "leaver_match"}

if _pg:
    import psycopg

    _conn = psycopg.connect(URL, autocommit=True)
    _conn.execute(open(os.path.join(os.path.dirname(__file__), "..", "schema.sql")).read())
else:
    _conn = sqlite3.connect(":memory:", check_same_thread=False)
    _conn.row_factory = sqlite3.Row
    _conn.execute("CREATE TABLE grants(id TEXT PRIMARY KEY,data TEXT)")
    _conn.execute("CREATE TABLE leavers(id TEXT PRIMARY KEY,data TEXT)")


def _key(d):
    return (d["app"].strip().lower(), d["email"].strip().lower())


def _norm_name(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _save(d):
    if _pg:
        cols = ",".join(COLS)
        marks = ",".join(["%s"] * len(COLS))
        updates = ",".join(f"{c}=EXCLUDED.{c}" for c in COLS[1:])
        _conn.execute(
            f"INSERT INTO grants({cols}) VALUES({marks}) ON CONFLICT(id) DO UPDATE SET {updates}",
            tuple((d.get(c) or None) if c in DATE_COLS else d.get(c) for c in COLS),
        )
    else:
        _conn.execute("INSERT OR REPLACE INTO grants VALUES(?,?)", (d["id"], json.dumps(d)))
        _conn.commit()


def _delete(gid):
    if _pg:
        _conn.execute("DELETE FROM grants WHERE id=%s", (gid,))
    else:
        _conn.execute("DELETE FROM grants WHERE id=?", (gid,))
        _conn.commit()


def _match_leaver(d):
    """Cross-match stored HR leavers: email primary, exact full name lower
    confidence; future termination is upcoming, not flagged yet."""
    today = date.today().isoformat()
    due = [l for l in all_leavers() if not l.get("termination_date") or l["termination_date"] <= today]
    hit = next((l for l in due if l.get("email") and l["email"].lower() == d["email"].strip().lower()), None)
    match = "email" if hit else ""
    if not hit and len(_norm_name(d.get("name")).split()) >= 2:
        hit = next((l for l in due if _norm_name(l.get("name")) == _norm_name(d.get("name"))), None)
        match = "name" if hit else ""
    if hit and d["employment"] not in ("revoked", "deactivated", "invited"):
        d["employment"] = "leaver"
        d["leaver_match"] = match
        d["termination_date"] = hit.get("termination_date") or d.get("termination_date") or ""
    return d


def add(d):
    """Insert, or update the existing app+identity grant keeping its id,
    review decision and exception; unknown (None) fields never erase known
    evidence; first real grant auto-clears SAMPLE (mirrors mergeGrants)."""
    d = dict(d)
    for c in COLS[1:]:
        d.setdefault(c, "" if c in TEXT_COLS or c in DATE_COLS else None)
    d.setdefault("last_login_known", True)
    d.setdefault("sample", False)
    existing = all_grants()
    if not d["sample"]:
        for g in existing:
            if g.get("sample"):
                _delete(g["id"])
        existing = [g for g in existing if not g.get("sample")]
    elif any(not g.get("sample") for g in existing):
        return d  # sample never joins real data
    prev = next((g for g in existing if _key(g) == _key(d)), None)
    if prev:
        d["id"] = prev["id"]
        d["review"] = prev["review"]
        d["name"] = d["name"] or prev.get("name", "")
        d["role"] = d["role"] or prev.get("role", "")
        for c in ("admin", "mfa", "external"):
            if d.get(c) is None:
                d[c] = prev.get(c)
        if d["employment"] == "unknown":
            d["employment"] = prev["employment"]
            d["leaver_match"] = d["leaver_match"] or prev.get("leaver_match", "")
            d["termination_date"] = d["termination_date"] or prev.get("termination_date", "")
        elif d["employment"] != "leaver":
            d["leaver_match"] = ""
            d["termination_date"] = ""
        if not d["last_login_known"] and prev.get("last_login"):
            d["last_login"] = prev["last_login"]
            d["last_login_known"] = True
        d["exception_reason"] = d["exception_reason"] or prev.get("exception_reason", "")
        d["exception_until"] = d["exception_until"] or prev.get("exception_until", "")
        d["source"] = d["source"] or prev.get("source", "")
        d["imported_at"] = d["imported_at"] or prev.get("imported_at", "")
        d["sample"] = bool(prev.get("sample") and d["sample"])
    else:
        d["id"] = uuid.uuid4().hex[:12]
    if not d["sample"]:
        d = _match_leaver(d)
    _save(d)
    return d


def all_grants():
    if _pg:
        rows = _conn.execute(f"SELECT {','.join(COLS)} FROM grants").fetchall()
        return [dict(zip(COLS, [str(v) if c in DATE_COLS and v else (v or "" if c in DATE_COLS or c in TEXT_COLS else v)
                                 for c, v in zip(COLS, r)])) for r in rows]
    return [json.loads(r["data"]) for r in _conn.execute("SELECT data FROM grants")]


def decide(gid, review):
    if _pg:
        cur = _conn.execute("UPDATE grants SET review=%s WHERE id=%s", (review, gid))
        return cur.rowcount > 0
    for d in all_grants():
        if d["id"] == gid:
            d["review"] = review
            _conn.execute("UPDATE grants SET data=? WHERE id=?", (json.dumps(d), gid))
            _conn.commit()
            return True
    return False


def all_leavers():
    if _pg:
        rows = _conn.execute(f"SELECT {','.join(LEAVER_COLS)} FROM leavers").fetchall()
        return [dict(zip(LEAVER_COLS, [str(v) if v and c in DATE_COLS else (v or "") for c, v in zip(LEAVER_COLS, r)])) for r in rows]
    return [json.loads(r["data"]) for r in _conn.execute("SELECT data FROM leavers")]


def add_leavers(rows):
    """Dedupe by email (or name), then cross-match existing grants."""
    existing = all_leavers()
    by_key = {(l.get("email") or "").lower() or f"name:{_norm_name(l.get('name'))}": l for l in existing}
    added = updated = 0
    for row in rows:
        row = dict(row)
        row["email"] = (row.get("email") or "").strip().lower()
        row["name"] = (row.get("name") or "").strip()
        key = row["email"] or f"name:{_norm_name(row['name'])}"
        prev = by_key.get(key)
        if prev:
            row["id"] = prev["id"]
            row["name"] = row["name"] or prev.get("name", "")
            row["termination_date"] = row.get("termination_date") or prev.get("termination_date", "")
            updated += 1
        else:
            row["id"] = uuid.uuid4().hex[:12]
            added += 1
        by_key[key] = row
        if _pg:
            cols = ",".join(LEAVER_COLS)
            marks = ",".join(["%s"] * len(LEAVER_COLS))
            updates = ",".join(f"{c}=EXCLUDED.{c}" for c in LEAVER_COLS[1:])
            _conn.execute(
                f"INSERT INTO leavers({cols}) VALUES({marks}) ON CONFLICT(id) DO UPDATE SET {updates}",
                tuple((row.get(c) or None) if c in DATE_COLS else row.get(c, "") for c in LEAVER_COLS),
            )
        else:
            _conn.execute("INSERT OR REPLACE INTO leavers VALUES(?,?)", (row["id"], json.dumps(row)))
            _conn.commit()
    matched = 0
    for g in all_grants():
        if g.get("sample"):
            continue
        before = g["employment"]
        g = _match_leaver(g)
        if g["employment"] == "leaver":
            matched += 1
            if before != "leaver":
                _save(g)
    return {"added": added, "updated": updated, "matched_grants": matched, "leavers": all_leavers()}
