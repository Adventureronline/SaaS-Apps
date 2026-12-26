import json
import os
import sqlite3
import uuid

URL = os.environ.get("DATABASE_URL", "sqlite::memory:")
_pg = URL.startswith("postgres")
COLS = ["id", "app", "email", "name", "role", "admin", "mfa", "external",
        "employment", "last_login", "last_login_known", "review"]

if _pg:
    import psycopg

    _conn = psycopg.connect(URL, autocommit=True)
    _conn.execute(open(os.path.join(os.path.dirname(__file__), "..", "schema.sql")).read())
else:
    _conn = sqlite3.connect(":memory:", check_same_thread=False)
    _conn.row_factory = sqlite3.Row
    _conn.execute("CREATE TABLE grants(id TEXT PRIMARY KEY,data TEXT)")


def _key(d):
    return (d["app"].strip().lower(), d["email"].strip().lower())


def add(d):
    """Insert, or update the existing app+identity grant keeping its id and
    review decision (mirrors mergeGrants in src/lib.ts)."""
    d = dict(d)
    d.setdefault("name", "")
    d.setdefault("last_login_known", True)
    prev = next((g for g in all_grants() if _key(g) == _key(d)), None)
    if prev:
        d["id"] = prev["id"]
        d["review"] = prev["review"]
        d["name"] = d["name"] or prev.get("name", "")
        if not d["last_login_known"] and prev.get("last_login"):
            d["last_login"] = prev["last_login"]
            d["last_login_known"] = True
    else:
        d["id"] = uuid.uuid4().hex[:12]
    if _pg:
        _conn.execute(
            "INSERT INTO grants(id,app,email,name,role,admin,mfa,external,employment,last_login,last_login_known,review) "
            "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
            "ON CONFLICT(id) DO UPDATE SET app=EXCLUDED.app,email=EXCLUDED.email,name=EXCLUDED.name,"
            "role=EXCLUDED.role,admin=EXCLUDED.admin,mfa=EXCLUDED.mfa,external=EXCLUDED.external,"
            "employment=EXCLUDED.employment,last_login=EXCLUDED.last_login,"
            "last_login_known=EXCLUDED.last_login_known,review=EXCLUDED.review",
            (d["id"], d["app"], d["email"], d["name"], d["role"], d["admin"], d["mfa"],
             d["external"], d["employment"], d["last_login"] or None, d["last_login_known"], d["review"]),
        )
    else:
        _conn.execute("INSERT OR REPLACE INTO grants VALUES(?,?)", (d["id"], json.dumps(d)))
        _conn.commit()
    return d


def all_grants():
    if _pg:
        rows = _conn.execute(f"SELECT {','.join(COLS)} FROM grants").fetchall()
        return [dict(zip(COLS, [str(v) if COLS[i] == "last_login" and v else (v or "" if COLS[i] in ("last_login", "name") else v)
                                 for i, v in enumerate(r)])) for r in rows]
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
