"""RotateWise API — metadata only. Secret values are refused with 422,
mirroring the app. SQLite fallback; PostgreSQL schema in schema.sql."""
import json, os, re, sqlite3
from datetime import date, timedelta
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="RotateWise API")
DB = os.environ.get("ROTATEWISE_DB", "rotatewise.db")
POLICIES = {"prod": 90, "staging": 180, "dev": 365, "api_token_cap": 180, "password_cap": 90, "due_soon_days": 14}
SECRET_PATTERNS = [
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----", r"\bAKIA[0-9A-Z]{16}\b",
    r"\bghp_[A-Za-z0-9]{30,}\b", r"\bgithub_pat_[A-Za-z0-9_]{30,}\b",
    r"\bsk-(ant-)?[A-Za-z0-9_-]{20,}\b", r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b",
    r"\bAIza[0-9A-Za-z_-]{30,}\b",
    r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b",
    r"\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{4,}",
    r"\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s:@]+@",
]
FORBIDDEN = {"value", "secret", "secret_value", "password", "passwd", "token",
             "api_key", "apikey", "private_key", "credential", "credentials"}

def conn():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row
    c.execute("""CREATE TABLE IF NOT EXISTS secrets(
      id INTEGER PRIMARY KEY, name TEXT, system TEXT, owner TEXT, environment TEXT,
      kind TEXT, created_at TEXT, last_rotated_at TEXT, policy_days_override INTEGER,
      dependents TEXT, criticality TEXT, exception TEXT, evidence_url TEXT, notes TEXT)""")
    c.execute("CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT, action TEXT, secret_name TEXT, detail TEXT)")
    return c

def refuse_secret_values(payload: dict):
    for k, v in payload.items():
        if k.lower() in FORBIDDEN and str(v or "").strip():
            raise HTTPException(422, f"Refused: field '{k}' would store a secret value. RotateWise is metadata only.")
        if isinstance(v, str) and any(re.search(p, v, re.I) for p in SECRET_PATTERNS):
            raise HTTPException(422, f"Refused: field '{k}' looks like a secret value. Metadata only.")
        if isinstance(v, dict):
            refuse_secret_values(v)

class SecretIn(BaseModel):
    name: str; system: str = ""; owner: str = ""; environment: str = "prod"
    kind: str = "api-key"; created_at: str = ""; last_rotated_at: str = ""
    policy_days_override: int | None = None; dependents: list[str] = []
    criticality: str = "medium"; exception: dict | None = None
    evidence_url: str = ""; notes: str = ""

def parse_date(s):
    try: return date.fromisoformat((s or "")[:10])
    except ValueError: return None

def policy_days(s):
    if s.get("policy_days_override"):
        return s["policy_days_override"], f"per-secret override {s['policy_days_override']}d"
    days = POLICIES.get(s.get("environment", "prod"), 90)
    source = f"{s.get('environment','prod')} policy {days}d"
    if s.get("kind") == "api-token" and POLICIES["api_token_cap"] < days:
        days, source = POLICIES["api_token_cap"], f"API-token cap {days}d"
    if s.get("kind") == "password" and POLICIES["password_cap"] < days:
        days, source = POLICIES["password_cap"], f"password cap {days}d"
    return days, source

def assess(s, today):
    days, source = policy_days(s)
    base = parse_date(s.get("last_rotated_at")) or parse_date(s.get("created_at"))
    exc = s.get("exception") or {}
    exc_exp = parse_date(exc.get("expires_at") or exc.get("expiresAt"))
    exc_valid = bool(exc.get("reason") and (exc.get("approved_by") or exc.get("approvedBy")) and exc_exp)
    exc_expired = bool(exc_exp and exc_exp < today)
    if not base:
        return {"name": s["name"], "status": "unknown", "policy_days": days, "policy_source": source,
                "due_date": None, "days_left": None, "exception_expired": exc_expired}
    due = base + timedelta(days=days)
    left = (due - today).days
    status = "overdue" if left < 0 else "due-soon" if left <= POLICIES["due_soon_days"] else "ok"
    if status == "overdue" and exc_valid and not exc_expired:
        status = "exception"
    return {"name": s["name"], "status": status, "policy_days": days, "policy_source": source,
            "due_date": due.isoformat(), "days_left": left, "exception_expired": exc_expired,
            "never_rotated": not parse_date(s.get("last_rotated_at"))}

def rows():
    c = conn(); out = []
    for r in c.execute("SELECT * FROM secrets ORDER BY id"):
        d = dict(r); d["dependents"] = json.loads(d["dependents"] or "[]")
        d["exception"] = json.loads(d["exception"]) if d["exception"] else None
        out.append(d)
    c.close(); return out

@app.get("/health")
def health(): return {"ok": True, "service": "rotatewise", "metadata_only": True}

@app.get("/policies")
def policies(): return POLICIES

@app.post("/secrets")
def add_secret(body: SecretIn):
    payload = body.model_dump()
    refuse_secret_values(payload)
    if body.evidence_url and not re.match(r"https?://", body.evidence_url):
        raise HTTPException(422, "Evidence link must start with http:// or https://.")
    if body.exception and not (body.exception.get("reason") and
            (body.exception.get("approved_by") or body.exception.get("approvedBy")) and
            parse_date(body.exception.get("expires_at") or body.exception.get("expiresAt"))):
        raise HTTPException(422, "Exception needs reason, approver, and valid expiry — otherwise not honored.")
    c = conn()
    cur = c.execute("""INSERT INTO secrets(name,system,owner,environment,kind,created_at,last_rotated_at,
      policy_days_override,dependents,criticality,exception,evidence_url,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
      (body.name, body.system, body.owner, body.environment, body.kind, body.created_at,
       body.last_rotated_at, body.policy_days_override, json.dumps(body.dependents),
       body.criticality, json.dumps(body.exception) if body.exception else None,
       body.evidence_url, body.notes))
    c.execute("INSERT INTO audit(at,action,secret_name,detail) VALUES(date('now'),'added',?,?)",
              (body.name, f"{body.environment} {body.kind}"))
    c.commit(); c.close()
    return {"id": cur.lastrowid, "assessment": assess(payload, date.today())}

@app.get("/secrets")
def list_secrets(): return rows()

@app.get("/findings")
def get_findings(today: str = ""):
    t = parse_date(today) or date.today()
    out = []
    for s in rows():
        a = assess(s, t)
        if a["status"] == "overdue":
            sev = "CRITICAL" if s["environment"] == "prod" and s["criticality"] == "critical" else \
                  "HIGH" if s["environment"] == "prod" else "MEDIUM"
            out.append({"severity": sev, "title": f"Overdue rotation: {s['name']}", **a})
        if a["exception_expired"] and a["status"] == "overdue":
            out.append({"severity": "HIGH", "title": f"Exception expired: {s['name']}", **a})
        if a["status"] == "unknown":
            out.append({"severity": "MEDIUM", "title": f"Unknown age: {s['name']}", **a})
        if not (s.get("owner") or "").strip():
            out.append({"severity": "MEDIUM", "title": f"No owner: {s['name']}", **a})
    rank = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}
    return sorted(out, key=lambda f: rank[f["severity"]])

@app.get("/calendar")
def get_calendar(today: str = "", horizon_days: int = 90):
    t = parse_date(today) or date.today()
    items = [assess(s, t) for s in rows()]
    return sorted([a for a in items if a["days_left"] is not None and a["days_left"] <= horizon_days],
                  key=lambda a: a["due_date"])

@app.post("/secrets/{secret_id}/rotate")
def rotate(secret_id: int):
    c = conn()
    cur = c.execute("UPDATE secrets SET last_rotated_at=date('now'), exception=NULL WHERE id=?", (secret_id,))
    if cur.rowcount == 0:
        c.close(); raise HTTPException(404, "No such secret metadata record.")
    name = c.execute("SELECT name FROM secrets WHERE id=?", (secret_id,)).fetchone()["name"]
    c.execute("INSERT INTO audit(at,action,secret_name,detail) VALUES(date('now'),'rotated',?,?)",
              (name, "Marked rotated; old credential must be revoked."))
    c.commit(); c.close()
    return {"rotated": name, "reminder": "Revoke the old credential — that finishes the rotation."}

@app.get("/audit")
def get_audit():
    c = conn(); out = [dict(r) for r in c.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 500")]
    c.close(); return out
