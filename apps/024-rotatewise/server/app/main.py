"""RotateWise API v0.2.0 — metadata only, mirroring the app core.

Secret values are refused (422) on direct writes and stripped+counted on
import; they are never stored or exported. Unknown environment = unknown
policy (needs-classification, never the lax dev default, never ok). Future
dates read invalid/unknown. Exception expiry is a LOCAL calendar date:
honored through that day, expired from the next local day (date.today()
is local). SQLite fallback; PostgreSQL schema in schema.sql.
"""
import csv, io, json, os, re, sqlite3
from datetime import date, datetime, timedelta, timezone
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

VERSION = "0.2.0"
app = FastAPI(title="RotateWise API", version=VERSION)
DB = os.environ.get("ROTATEWISE_DB", "rotatewise.db")
POLICIES = {"prod": 90, "staging": 180, "dev": 365, "api_token_cap": 180, "password_cap": 90, "due_soon_days": 14}
SECRET_PATTERNS = [
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----", r"\bA[KS]IA[0-9A-Z]{16}\b",
    r"\bghp_[A-Za-z0-9]{30,}\b", r"\bgithub_pat_[A-Za-z0-9_]{30,}\b",
    r"\bglpat-[A-Za-z0-9_-]{15,}\b", r"\bsk-(ant-)?[A-Za-z0-9_-]{20,}\b",
    r"\b[sr]k_(live|test)_[A-Za-z0-9]{16,}\b", r"\bwhsec_[A-Za-z0-9]{16,}\b",
    r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b", r"\bxapp-[A-Za-z0-9-]{10,}\b",
    r"\bAIza[0-9A-Za-z_-]{30,}\b", r"\bnpm_[A-Za-z0-9]{30,}\b",
    r"\bpypi-[A-Za-z0-9_-]{30,}\b", r"\bhf_[A-Za-z0-9]{30,}\b",
    r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b",
    r"\bbearer\s+[A-Za-z0-9._-]{16,}",
    r"\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret)\s*[:=]\s*\S{4,}",
    r"\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s:@]+@",
]
# Exact-match after removing _/-/spaces: secret_name / password_last_changed
# (metadata) do not match; SecretString / secret_value / api-key do.
FORBIDDEN = {"value", "secret", "secretvalue", "secretstring", "secretbinary",
             "password", "passwd", "pwd", "passphrase", "token", "accesstoken",
             "refreshtoken", "idtoken", "sessiontoken", "apikey", "apisecret",
             "clientsecret", "privatekey", "signingkey", "encryptionkey",
             "masterkey", "credential", "credentials", "authorization", "auth",
             "bearer", "connectionstring", "otp", "totp", "seed", "mnemonic"}
CRIT_RANK = {"critical": 4, "high": 3, "medium": 2, "low": 1}

def norm_key(k): return re.sub(r"[_\-\s]", "", str(k).lower())

def strip_secret_fields(raw, _key=""):
    """Remove value-shaped fields recursively (tags subtrees are metadata).
    Returns (clean, stripped_count)."""
    if isinstance(raw, list):
        out, n = [], 0
        for x in raw:
            c, m = strip_secret_fields(x, _key); out.append(c); n += m
        return out, n
    if isinstance(raw, dict):
        out, n = {}, 0
        for k, v in raw.items():
            if _key != "tags" and norm_key(k) in FORBIDDEN:
                if v is not None and str(v).strip():
                    n += 1
                continue
            c, m = strip_secret_fields(v, norm_key(k)); out[k] = c; n += m
        return out, n
    return raw, 0

def detect_secret(text):
    # ARNs are metadata; "...:secret:prod/payments" is not a labelled value.
    scanned = re.sub(r"\barn:[a-z0-9-]+:[a-z0-9-]+:[^:\s]*:[^:\s]*:[^\s]+", " ", text or "", flags=re.I)
    return any(re.search(p, scanned, re.I) for p in SECRET_PATTERNS)

def refuse_secret_values(payload: dict):
    for k, v in payload.items():
        if norm_key(k) in FORBIDDEN and str(v or "").strip():
            raise HTTPException(422, f"Refused: field '{k}' would store a secret value. RotateWise is metadata only.")
        if isinstance(v, str) and detect_secret(v):
            raise HTTPException(422, f"Refused: field '{k}' looks like a secret value. Metadata only.")
        if isinstance(v, dict):
            refuse_secret_values(v)
        if isinstance(v, list):
            for x in v:
                if isinstance(x, str) and detect_secret(x):
                    raise HTTPException(422, f"Refused: field '{k}' looks like a secret value. Metadata only.")

def conn():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row
    c.execute("""CREATE TABLE IF NOT EXISTS secrets(
      id INTEGER PRIMARY KEY, name TEXT, system TEXT, owner TEXT, environment TEXT,
      kind TEXT, created_at TEXT, last_rotated_at TEXT, policy_days_override INTEGER,
      dependents TEXT, criticality TEXT, exception TEXT, evidence_url TEXT, notes TEXT,
      source TEXT DEFAULT 'manual', imported_at TEXT, rotation_enabled INTEGER)""")
    cols = {r[1] for r in c.execute("PRAGMA table_info(secrets)")}
    for col, ddl in [("source", "TEXT DEFAULT 'manual'"), ("imported_at", "TEXT"),
                     ("rotation_enabled", "INTEGER")]:
        if col not in cols:
            c.execute(f"ALTER TABLE secrets ADD COLUMN {col} {ddl}")
    c.execute("CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT, action TEXT, secret_name TEXT, detail TEXT)")
    return c

class SecretIn(BaseModel):
    name: str; system: str = ""; owner: str = ""; environment: str = "unknown"
    kind: str = "api-key"; created_at: str = ""; last_rotated_at: str = ""
    policy_days_override: int | None = None; dependents: list[str] = []
    criticality: str = "medium"; exception: dict | None = None
    evidence_url: str = ""; notes: str = ""; source: str = "manual"
    rotation_enabled: bool | None = None

class ImportIn(BaseModel):
    text: str

def parse_date(s):
    try: return date.fromisoformat(str(s or "")[:10])
    except ValueError: return None

def cloud_date(v):
    if v is None or v == "":
        return ""
    if isinstance(v, (int, float)):
        ms = v if v > 1e11 else v * 1000
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).date().isoformat()  # epoch -> UTC date
    s = str(v).strip()
    if re.fullmatch(r"(n/a|not_supported|no_information|never|none)", s, re.I):
        return ""
    return s[:10] if parse_date(s) else ""

def parse_env(raw):
    e = str(raw or "").strip().lower()
    if e.startswith("prod") or e in ("production", "live"): return "prod"
    if e.startswith("stag") or e in ("stage", "preprod", "uat", "qa"): return "staging"
    if e.startswith("dev") or e in ("development", "test", "sandbox", "local"): return "dev"
    return "unknown"  # never default to the laxest policy

def policy_days(s):
    needs = s.get("environment") == "unknown"
    if s.get("policy_days_override"):
        return s["policy_days_override"], f"per-secret override {s['policy_days_override']}d", needs
    if needs:
        return None, "environment unknown — no policy until classified (never assumed dev)", True
    days = POLICIES.get(s.get("environment"), 90)
    source = f"{s.get('environment')} policy {days}d"
    if s.get("kind") == "api-token" and POLICIES["api_token_cap"] < days:
        days, source = POLICIES["api_token_cap"], f"API-token cap {days}d"
    if s.get("kind") == "password" and POLICIES["password_cap"] < days:
        days, source = POLICIES["password_cap"], f"password cap {days}d"
    return days, source, False

def assess(s, today):
    days, source, needs = policy_days(s)
    rotated, created = parse_date(s.get("last_rotated_at")), parse_date(s.get("created_at"))
    exc = s.get("exception") or {}
    exc_exp = parse_date(exc.get("expires_at") or exc.get("expiresAt"))
    exc_valid = bool(exc.get("reason") and (exc.get("approved_by") or exc.get("approvedBy")) and exc_exp)
    exc_expired = bool(exc_exp and exc_exp < today)  # local-date boundary: honored through expiry day
    out = {"name": s["name"], "policy_days": days, "policy_source": source,
           "needs_classification": needs, "exception_expired": exc_expired,
           "never_rotated": rotated is None, "invalid_date": None,
           "due_date": None, "days_left": None, "age_days": None}
    invalid = None
    if rotated and rotated > today:
        invalid = f"last-rotated date {s.get('last_rotated_at','')[:10]} is in the future"
    elif created and created > today:
        invalid = f"created date {s.get('created_at','')[:10]} is in the future"
    elif rotated and created and rotated < created:
        invalid = "last-rotated date is before the created date"
    if invalid:
        out.update(status="needs-classification" if needs else "unknown", invalid_date=invalid)
        return out
    base = rotated or created
    if not base or days is None:
        out.update(status="needs-classification" if needs else "unknown",
                   age_days=(today - base).days if base else None)
        return out
    due = base + timedelta(days=days)
    left = (due - today).days
    status = "overdue" if left < 0 else "due-soon" if left <= POLICIES["due_soon_days"] else "ok"
    if status == "overdue" and exc_valid and not exc_expired:
        status = "exception"
    if needs:
        status = "needs-classification"  # unknown env is never ok
    out.update(status=status, due_date=due.isoformat(), days_left=left, age_days=(today - base).days)
    return out

def rows():
    c = conn(); out = []
    for r in c.execute("SELECT * FROM secrets ORDER BY id"):
        d = dict(r); d["dependents"] = json.loads(d["dependents"] or "[]")
        d["exception"] = json.loads(d["exception"]) if d["exception"] else None
        d["rotation_enabled"] = None if d.get("rotation_enabled") is None else bool(d["rotation_enabled"])
        out.append(d)
    c.close(); return out

def validate(body: SecretIn):
    refuse_secret_values(body.model_dump())
    if body.environment not in ("prod", "staging", "dev", "unknown"):
        raise HTTPException(422, "Environment must be prod, staging, dev, or unknown (unknown is flagged, never treated as dev).")
    if body.evidence_url and not re.match(r"https?://", body.evidence_url):
        raise HTTPException(422, "Evidence link must start with http:// or https://.")
    if body.policy_days_override is not None and not (0 < body.policy_days_override <= 3650):
        raise HTTPException(422, "Policy override must be 1–3650 days.")
    if body.exception and not (body.exception.get("reason") and
            (body.exception.get("approved_by") or body.exception.get("approvedBy")) and
            parse_date(body.exception.get("expires_at") or body.exception.get("expiresAt"))):
        raise HTTPException(422, "Exception needs reason, approver, and valid expiry — otherwise not honored.")

def upsert(c, s: dict):
    """Insert or update-in-place by name+system+environment (unknown env
    matches a classified record). Returns (id, updated)."""
    existing = None
    for r in c.execute("SELECT * FROM secrets"):
        d = dict(r)
        same = (d["name"].strip().lower() == s["name"].strip().lower() and
                (d["system"] or "").strip().lower() == (s.get("system") or "").strip().lower())
        if same and (d["environment"] == s["environment"] or
                     d["environment"] == "unknown" or s["environment"] == "unknown"):
            existing = d; break
    today = date.today().isoformat()
    if existing:
        merged = dict(existing)
        for k in ("owner", "created_at", "last_rotated_at", "evidence_url", "notes"):
            if s.get(k):
                merged[k] = s[k]
        if s["environment"] != "unknown":
            merged["environment"] = s["environment"]
        if s.get("kind") and s["kind"] != "other":
            merged["kind"] = s["kind"]
        if s.get("policy_days_override") is not None:
            merged["policy_days_override"] = s["policy_days_override"]
        deps = list(dict.fromkeys(json.loads(existing["dependents"] or "[]") + (s.get("dependents") or [])))
        crit = s.get("criticality") or "medium"
        if CRIT_RANK.get(crit, 2) <= CRIT_RANK.get(existing["criticality"] or "medium", 2):
            crit = existing["criticality"] or crit
        exc = s.get("exception") or (json.loads(existing["exception"]) if existing["exception"] else None)
        rot = s.get("rotation_enabled")
        if rot is None:
            rot = existing.get("rotation_enabled")
        c.execute("""UPDATE secrets SET owner=?,environment=?,kind=?,created_at=?,last_rotated_at=?,
          policy_days_override=?,dependents=?,criticality=?,exception=?,evidence_url=?,notes=?,
          source=?,imported_at=?,rotation_enabled=? WHERE id=?""",
          (merged["owner"], merged["environment"], merged["kind"], merged["created_at"],
           merged["last_rotated_at"], merged["policy_days_override"], json.dumps(deps), crit,
           json.dumps(exc) if exc else None, merged["evidence_url"], merged["notes"],
           s.get("source") or "manual", today,
           None if rot is None else int(bool(rot)), existing["id"]))
        return existing["id"], True
    cur = c.execute("""INSERT INTO secrets(name,system,owner,environment,kind,created_at,last_rotated_at,
      policy_days_override,dependents,criticality,exception,evidence_url,notes,source,imported_at,rotation_enabled)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
      (s["name"], s.get("system", ""), s.get("owner", ""), s["environment"], s.get("kind", "other"),
       s.get("created_at", ""), s.get("last_rotated_at", ""), s.get("policy_days_override"),
       json.dumps(s.get("dependents") or []), s.get("criticality", "medium"),
       json.dumps(s["exception"]) if s.get("exception") else None,
       s.get("evidence_url", ""), s.get("notes", ""), s.get("source") or "manual", today,
       None if s.get("rotation_enabled") is None else int(bool(s["rotation_enabled"]))))
    return cur.lastrowid, False

@app.get("/health")
def health(): return {"ok": True, "service": "rotatewise", "version": VERSION, "metadata_only": True}

@app.get("/policies")
def policies(): return POLICIES

@app.post("/secrets")
def add_secret(body: SecretIn):
    validate(body)
    payload = body.model_dump()
    c = conn()
    sid, updated = upsert(c, payload)
    c.execute("INSERT INTO audit(at,action,secret_name,detail) VALUES(date('now'),?,?,?)",
              ("updated" if updated else "added", body.name, f"{body.environment} {body.kind}"))
    c.commit(); c.close()
    return {"id": sid, "updated": updated, "assessment": assess(payload, date.today())}

@app.put("/secrets/{secret_id}")
def edit_secret(secret_id: int, body: SecretIn):
    """Edit in place: replaces the record's metadata, keeps its id."""
    validate(body)
    c = conn()
    if not c.execute("SELECT id FROM secrets WHERE id=?", (secret_id,)).fetchone():
        c.close(); raise HTTPException(404, "No such secret metadata record.")
    c.execute("""UPDATE secrets SET name=?,system=?,owner=?,environment=?,kind=?,created_at=?,
      last_rotated_at=?,policy_days_override=?,dependents=?,criticality=?,exception=?,
      evidence_url=?,notes=?,rotation_enabled=? WHERE id=?""",
      (body.name, body.system, body.owner, body.environment, body.kind, body.created_at,
       body.last_rotated_at, body.policy_days_override, json.dumps(body.dependents),
       body.criticality, json.dumps(body.exception) if body.exception else None,
       body.evidence_url, body.notes,
       None if body.rotation_enabled is None else int(body.rotation_enabled), secret_id))
    c.execute("INSERT INTO audit(at,action,secret_name,detail) VALUES(date('now'),'edited',?,?)",
              (body.name, f"{body.environment} {body.kind}"))
    c.commit(); c.close()
    return {"id": secret_id, "assessment": assess(body.model_dump(), date.today())}

@app.get("/secrets")
def list_secrets(): return rows()

@app.get("/findings")
def get_findings(today: str = ""):
    t = parse_date(today) or date.today()
    out = []
    for s in rows():
        a = assess(s, t)
        if a["needs_classification"]:
            out.append({"severity": "HIGH", "title": f"Needs classification: {s['name']}", **a})
        if a["invalid_date"]:
            out.append({"severity": "HIGH", "title": f"Invalid date: {s['name']}", **a})
        if a["status"] == "overdue":
            sev = "CRITICAL" if s["environment"] == "prod" and s["criticality"] == "critical" else \
                  "HIGH" if s["environment"] == "prod" else "MEDIUM"
            out.append({"severity": sev, "title": f"Overdue rotation: {s['name']}", **a})
        if a["exception_expired"] and a["status"] == "overdue":
            out.append({"severity": "HIGH", "title": f"Exception expired: {s['name']}", **a})
        if a["status"] == "due-soon":
            out.append({"severity": "MEDIUM", "title": f"Due in {a['days_left']}d: {s['name']}", **a})
        if a["status"] == "exception":
            out.append({"severity": "LOW", "title": f"Under exception: {s['name']}", **a})
        if a["status"] == "unknown" and not a["invalid_date"]:
            out.append({"severity": "MEDIUM", "title": f"Unknown age: {s['name']}", **a})
        if s.get("rotation_enabled") is False:
            out.append({"severity": "MEDIUM", "title": f"Auto-rotation off: {s['name']}", **a})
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

# ---------- import: generic CSV/JSON, IAM report, AWS SM, Azure KV, backup ----------
def tag_value(tags, keys):
    if isinstance(tags, list):
        for t in tags:
            if isinstance(t, dict) and str(t.get("Key") or t.get("key") or "").lower() in keys:
                return str(t.get("Value") or t.get("value") or "")
    elif isinstance(tags, dict):
        for k, v in tags.items():
            if k.lower() in keys:
                return str(v or "")
    return ""

def safe_text(v, notices, field):
    s = str(v or "").strip()
    if detect_secret(s):
        notices.append(f"Dropped {field}: it looked like a secret value. Values are never stored.")
        return ""
    return s

def record_to_meta(r, source, notices):
    def pick(*names):
        for n in names:
            for key in (n, n.replace("_", ""), re.sub(r"_([a-z])", lambda m: m.group(1).upper(), n)):
                v = r.get(key)
                if v is not None and v != "":
                    return str(v)
        return ""
    deps = r.get("dependents") or r.get("blast_radius") or r.get("used_by") or []
    if isinstance(deps, str):
        deps = [x.strip() for x in re.split(r"[;|]", deps) if x.strip()]
    exc = r.get("exception") if isinstance(r.get("exception"), dict) else None
    exc_exp = cloud_date((exc or {}).get("expiresAt") or (exc or {}).get("expires_at")) if exc \
        else cloud_date(pick("exception_expires_at", "exception_expires"))
    kind = re.sub(r"[\s_]+", "-", pick("kind", "type").lower())
    crit = pick("criticality").lower()
    override = pick("policy_days_override", "policy_days")
    return {
        "name": pick("name", "label", "secret_name"), "system": pick("system", "service", "provider"),
        "owner": pick("owner", "team"), "environment": parse_env(pick("environment", "env")),
        "kind": kind if kind in ("api-key", "api-token", "password", "certificate", "ssh-key", "database") else "other",
        "created_at": cloud_date(pick("created_at", "created")), "last_rotated_at": cloud_date(pick("last_rotated_at", "last_rotated", "rotated_at")),
        "policy_days_override": int(override) if override.isdigit() and int(override) > 0 else None,
        "dependents": [str(x).strip() for x in deps if str(x).strip()],
        "criticality": crit if crit in CRIT_RANK else "medium",
        "exception": ({"reason": str((exc or {}).get("reason") or pick("exception_reason")),
                       "approved_by": str((exc or {}).get("approvedBy") or (exc or {}).get("approved_by") or pick("exception_approved_by", "approved_by")),
                       "expires_at": exc_exp} if exc_exp else None),
        "evidence_url": pick("evidence_url", "evidence", "link") if re.match(r"https?://", pick("evidence_url", "evidence", "link")) else "",
        "notes": safe_text(pick("notes", "note"), notices, "notes"),
        "source": r.get("source") if source == "backup-restore" and r.get("source") else source,
        "rotation_enabled": r.get("rotationEnabled") if isinstance(r.get("rotationEnabled"), bool)
            else r.get("rotation_enabled") if isinstance(r.get("rotation_enabled"), bool) else None,
    }

def import_iam(rows_in, notices):
    items = []
    for r in rows_in:
        user = (r.get("user") or "").strip()
        if not user:
            continue
        is_root = user == "<root_account>"
        label = "AWS root account" if is_root else f"IAM user {user}"
        created, mfa_off = cloud_date(r.get("user_creation_time")), (r.get("mfa_active") or "").lower() == "false"
        arn = f"ARN {r['arn']}." if r.get("arn") else ""
        if (r.get("password_enabled") or "").lower() == "true":
            last_changed, nxt = cloud_date(r.get("password_last_changed")), cloud_date(r.get("password_next_rotation"))
            override = None
            if last_changed and nxt:
                d = (parse_date(nxt) - parse_date(last_changed)).days
                override = d if 0 < d <= 3650 else None
            items.append({"name": f"{label} — console password", "system": "AWS IAM", "owner": "",
                "environment": "unknown", "kind": "password", "created_at": created,
                "last_rotated_at": last_changed, "policy_days_override": override, "dependents": [],
                "criticality": "critical" if is_root else "high" if mfa_off else "medium", "exception": None,
                "evidence_url": "", "source": "import:iam-credential-report", "rotation_enabled": None,
                "notes": " ".join(x for x in [arn, "MFA not active." if mfa_off else "MFA active.",
                    f"AWS password_next_rotation {nxt}." if nxt else ""] if x)})
        for n in (1, 2):
            if (r.get(f"access_key_{n}_active") or "").lower() != "true":
                continue
            items.append({"name": f"{label} — access key {n}", "system": "AWS IAM", "owner": "",
                "environment": "unknown", "kind": "api-key", "created_at": created,
                "last_rotated_at": cloud_date(r.get(f"access_key_{n}_last_rotated")),
                "policy_days_override": None, "dependents": [],
                "criticality": "critical" if is_root else "high", "exception": None, "evidence_url": "",
                "source": "import:iam-credential-report", "rotation_enabled": None,
                "notes": " ".join(x for x in [arn, "IAM reports access_key_last_rotated as creation-or-last-rotation."] if x)})
    if items:
        notices.append("IAM credential report: environment unknown (IAM is global) — classify each record.")
    return items

def import_aws_sm(lst, notices):
    out = []
    for r in lst:
        if not isinstance(r, dict) or not (r.get("Name") or r.get("name")):
            continue
        rules = r.get("RotationRules") or r.get("rotationRules") or {}
        after = rules.get("AutomaticallyAfterDays") or rules.get("automaticallyAfterDays")
        rot = r.get("RotationEnabled", r.get("rotationEnabled"))
        out.append({"name": str(r.get("Name") or r.get("name")), "system": "AWS Secrets Manager",
            "owner": tag_value(r.get("Tags") or r.get("tags"), ("owner", "team")),
            "environment": parse_env(tag_value(r.get("Tags") or r.get("tags"), ("environment", "env"))),
            "kind": "other", "created_at": cloud_date(r.get("CreatedDate") or r.get("createdDate")),
            "last_rotated_at": cloud_date(r.get("LastRotatedDate") or r.get("lastRotatedDate")),
            "policy_days_override": int(after) if isinstance(after, (int, float)) and after > 0 else None,
            "dependents": [], "criticality": "medium", "exception": None, "evidence_url": "",
            "source": "import:aws-secrets-manager",
            "rotation_enabled": rot if isinstance(rot, bool) else None,
            "notes": " ".join(x for x in [safe_text(r.get("Description") or r.get("description"), notices, "description"),
                f"Last changed {cloud_date(r.get('LastChangedDate') or r.get('lastChangedDate'))}." if cloud_date(r.get("LastChangedDate") or r.get("lastChangedDate")) else "",
                f"ARN {r['ARN']}." if r.get("ARN") else ""] if x)})
    return out

def import_azure_kv(lst, notices):
    out = []
    for r in lst:
        if not isinstance(r, dict) or not r.get("name"):
            continue
        attrs = r.get("attributes") or {}
        m = re.search(r"https://([^.]+)\.vault\.azure\.net", str(r.get("id") or ""), re.I)
        expires = cloud_date(attrs.get("expires") or attrs.get("exp"))
        out.append({"name": str(r["name"]),
            "system": f"Azure Key Vault ({m.group(1)})" if m else "Azure Key Vault",
            "owner": tag_value(r.get("tags"), ("owner", "team")),
            "environment": parse_env(tag_value(r.get("tags"), ("environment", "env"))),
            "kind": "other", "created_at": cloud_date(attrs.get("created") or attrs.get("iat")),
            "last_rotated_at": cloud_date(attrs.get("updated") or attrs.get("nbf")),
            "policy_days_override": None, "dependents": [], "criticality": "medium",
            "exception": None, "evidence_url": "", "source": "import:azure-key-vault",
            "rotation_enabled": None,
            "notes": " ".join(x for x in ['Last-rotated uses Key Vault "updated" (last modification) as a proxy.',
                f"Expires {expires}." if expires else "",
                "Currently disabled in Key Vault." if attrs.get("enabled") is False else ""] if x)})
    return out

@app.post("/import")
def import_inventory(body: ImportIn):
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "Nothing to import.")
    errors, notices, items, stripped, fmt = [], [], [], 0, "csv"
    try:
        parsed = json.loads(text)
    except ValueError:
        parsed = None
    if parsed is not None:
        clean, stripped = strip_secret_fields(parsed)
        secret_list = clean.get("SecretList") or clean.get("secretList") if isinstance(clean, dict) else None
        arr = clean if isinstance(clean, list) else (clean.get("secrets") or clean.get("items")) if isinstance(clean, dict) else None
        if isinstance(secret_list, list):
            fmt, items = "aws-secrets-manager", import_aws_sm(secret_list, notices)
        elif isinstance(arr, list) and arr and all(isinstance(r, dict) and (r.get("attributes") or "vault.azure.net" in str(r.get("id") or "")) for r in arr):
            fmt, items = "azure-key-vault", import_azure_kv(arr, notices)
        elif isinstance(arr, list):
            fmt = "rotatewise-backup" if isinstance(clean, dict) and clean.get("app") == "rotatewise" else "json"
            source = "backup-restore" if fmt == "rotatewise-backup" else "import:json"
            for i, r in enumerate(arr):
                if not isinstance(r, dict):
                    errors.append(f"Row {i + 1} skipped: not an object."); continue
                s = record_to_meta(r, source, notices)
                if not s["name"].strip() or detect_secret(s["name"]):
                    errors.append(f"Row {i + 1} refused: missing name or name looks like a secret value."); continue
                items.append(s)
        else:
            errors.append("JSON must be an array, {secrets:[…]}, AWS list-secrets, or Azure Key Vault list.")
    else:
        reader = csv.DictReader(io.StringIO(text))
        rows_in = [{(k or "").strip().lower().replace(" ", "_").replace("-", "_"): (v or "").strip()
                    for k, v in row.items() if k} for row in reader]
        rows_in = [r for r in rows_in if any(r.values())]
        if not rows_in:
            errors.append("Could not parse CSV (header + at least one row) or JSON.")
        elif "access_key_1_last_rotated" in rows_in[0] or ("user" in rows_in[0] and "password_last_changed" in rows_in[0]):
            fmt, items = "iam-credential-report", import_iam(rows_in, notices)
            if not items:
                errors.append("IAM credential report parsed, but no enabled passwords or active access keys found.")
        else:
            for i, r in enumerate(rows_in):
                clean, n = strip_secret_fields(r); stripped += n
                s = record_to_meta(clean, "import:csv", notices)
                if not s["name"].strip() or detect_secret(s["name"]):
                    errors.append(f"Row {i + 1} refused: missing name or name looks like a secret value."); continue
                items.append(s)
    added = updated = 0
    c = conn()
    for s in items:
        _, was_updated = upsert(c, s)
        updated += was_updated; added += not was_updated
    if items:
        c.execute("INSERT INTO audit(at,action,secret_name,detail) VALUES(date('now'),'imported',?,?)",
                  (f"{len(items)} secret(s)", f"{fmt}: added {added}, updated {updated}"))
    c.commit(); c.close()
    if stripped:
        notices.append(f"Stripped {stripped} secret-value field(s) — values are never stored or exported.")
    return {"format": fmt, "added": added, "updated": updated,
            "stripped_secret_fields": stripped, "errors": errors, "notices": notices}

@app.get("/backup")
def backup():
    return {"app": "rotatewise", "version": VERSION, "items": rows(), "policies": POLICIES,
            "audit": get_audit()}
