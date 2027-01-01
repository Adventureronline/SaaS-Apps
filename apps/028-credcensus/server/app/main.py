"""CredCensus API — credential metadata census. Secret VALUES are refused, never stored. Zero LLM calls."""
import re, uuid
from collections import Counter
from datetime import date
from fastapi import FastAPI, HTTPException, Request
from .db import conn, init

app = FastAPI(title="CredCensus API", version="0.1.0")
init()

SECRET_PATTERNS = [
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "private key block"),
    (r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}", "sk- API key"),
    (r"\bgh[pousr]_[A-Za-z0-9]{20,}", "GitHub token"),
    (r"\bgithub_pat_[A-Za-z0-9_]{20,}", "GitHub fine-grained token"),
    (r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "AWS access key id"),
    (r"(?i)\bBearer\s+[A-Za-z0-9._-]{16,}", "Bearer token"),
    (r"\bxox[baprs]-[A-Za-z0-9-]{10,}", "Slack token"),
    (r"\bAIza[0-9A-Za-z_-]{20,}", "Google API key"),
    (r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", "JWT"),
]
SECRET_FIELDS = {"value", "secret", "secret_value", "password_value", "token_value", "private_key"}

def looks_like_secret(value: str):
    v = (value or "").strip()
    if not v: return None
    for pat, label in SECRET_PATTERNS:
        if re.search(pat, v): return label
    for tok in v.split():
        if len(tok) >= 40 and re.fullmatch(r"[A-Za-z0-9+/=]+", tok) and re.search(r"[a-z]", tok) and re.search(r"[A-Z]", tok) and re.search(r"[0-9]", tok):
            return "long high-entropy token"
    return None

def secret_in_fields(fields: dict):
    for k, v in fields.items():
        s = str(v or "").strip()
        if not s: continue
        if k.strip().lower() in SECRET_FIELDS: return f'field "{k}" holds a secret value'
        hit = looks_like_secret(s)
        if hit: return f'{hit} in field "{k}"'
    return None

ALIASES = {"name": ["name", "credential", "credential_name", "id", "credential_id", "key_name", "title"],
 "type": ["type", "credential_type", "kind"], "owner": ["owner", "owned_by", "team", "assignee"],
 "system": ["system", "service", "system_service", "provider", "platform", "app", "application"],
 "env": ["environment", "env"], "scope": ["scope", "permissions", "permission", "access", "role"],
 "created": ["created", "created_date", "created_at", "issued", "issued_date"],
 "expiry": ["expiry", "expires", "expiry_date", "expiration", "expires_at", "valid_until"],
 "last_used": ["last_used", "last_used_date", "last_seen", "last_active", "lastused"],
 "shared": ["shared", "is_shared"], "status": ["status", "state"]}

def pick(raw, field):
    keys = {re.sub(r"[\s-]+", "_", k.strip().lower()): k for k in raw}
    for a in ALIASES[field]:
        if a in keys and str(raw[keys[a]] or "").strip(): return str(raw[keys[a]]).strip()
    return ""

def date_or_empty(s):
    m = re.match(r"(\d{4}-\d{2}-\d{2})", s or "")
    if not m: return ""
    try: date.fromisoformat(m.group(1)); return m.group(1)
    except ValueError: return ""

def normalize(raw):
    secret = secret_in_fields(raw)
    if secret: raise HTTPException(422, f"Secret value refused ({secret}) — CredCensus stores metadata only, never the secret itself.")
    name = pick(raw, "name")
    if not name: raise HTTPException(422, "Missing credential name/id.")
    t = re.sub(r"[\s_]+", "-", pick(raw, "type").lower())
    t = {"apikey": "api-key", "api": "api-key", "certificate": "cert", "ssh": "ssh-key",
         "sa": "service-account", "passwd": "password"}.get(t, t or "other")
    e = pick(raw, "env").lower()
    e = {"production": "prod", "live": "prod", "stage": "staging", "development": "dev"}.get(e, e or "unknown")
    return {"id": uuid.uuid4().hex[:10], "name": name, "type": t, "owner": pick(raw, "owner"),
            "system": pick(raw, "system") or "unknown", "env": e, "scope": pick(raw, "scope"),
            "created": date_or_empty(pick(raw, "created")), "expiry": date_or_empty(pick(raw, "expiry")),
            "last_used": date_or_empty(pick(raw, "last_used")),
            "shared": 1 if re.fullmatch(r"(?i)yes|true|1|y|shared", pick(raw, "shared")) else 0,
            "status": "revoked" if re.search(r"revoked|disabled|deleted|inactive", pick(raw, "status").lower()) else "active"}

def rows():
    with conn() as c:
        return [dict(r) for r in c.execute("SELECT * FROM credentials").fetchall()]

ADMIN_RE = re.compile(r"administratoraccess|\badmin(istrator)?\b|\broot\b|full[\s-]?access|\*", re.I)
DEDUCTIONS = {"expired": 8, "admin-scope": 6, "ownerless": 6, "shared": 4, "prod-no-expiry": 4,
              "unused": 3, "duplicate-name": 3, "expiring-soon": 2, "no-created-date": 1}

def findings(creds, today=None):
    today = today or date.today().isoformat()
    active = [c for c in creds if c["status"] == "active"]
    out = []
    by_name = {}
    for c in active: by_name.setdefault(c["name"].lower(), []).append(c)
    def days(a, b): return (date.fromisoformat(b) - date.fromisoformat(a)).days
    for c in active:
        def add(rule, sev, reason): out.append({"cred_id": c["id"], "name": c["name"], "rule": rule, "severity": sev, "reason": reason})
        if not c["owner"]: add("ownerless", "high", f'No owner recorded — nobody is accountable for "{c["name"]}" ({c["system"]}, {c["env"]}).')
        if c["expiry"] and c["expiry"] < today: add("expired", "high", f'Expired {c["expiry"]} ({days(c["expiry"], today)}d ago) but still marked active.')
        elif c["expiry"] and days(today, c["expiry"]) <= 30: add("expiring-soon", "medium", f'Expires {c["expiry"]} (in {days(today, c["expiry"])}d) — rotation/reissue needs an owner and a date.')
        if c["last_used"] and days(c["last_used"], today) > 90: add("unused", "medium", f'Last used {c["last_used"]} ({days(c["last_used"], today)}d ago) — unused >90 days, candidate to revoke.')
        if ADMIN_RE.search(c["scope"] or ""): add("admin-scope", "high", f'Scope "{c["scope"]}" grants admin/wildcard access — blast radius is the whole {c["system"]}.')
        if c["shared"]: add("shared", "medium", f'Marked shared — more than one person/service uses "{c["name"]}", so revoking it breaks unknown dependents.')
        if c["env"] == "prod" and not c["expiry"]: add("prod-no-expiry", "medium", "Production credential with no expiry date — it lives forever unless someone remembers it.")
        systems = sorted({d["system"] for d in by_name.get(c["name"].lower(), [])})
        if len(systems) > 1: add("duplicate-name", "medium", f'Name "{c["name"]}" also exists on {", ".join(s for s in systems if s != c["system"])} — same name across systems invites mix-ups and missed revocation.')
        if not c["created"]: add("no-created-date", "low", f'No created date recorded — age of "{c["name"]}" is unknown.')
    sev = {"high": 0, "medium": 1, "low": 2}
    return sorted(out, key=lambda x: (sev[x["severity"]], x["name"]))

@app.get("/health")
def health(): return {"ok": True, "app": "CredCensus", "llm_calls": 0}

@app.post("/credentials")
async def add_credential(request: Request):
    raw = await request.json()
    cred = normalize(raw if isinstance(raw, dict) else {})
    with conn() as c:
        c.execute("INSERT INTO credentials(id,name,type,owner,system,env,scope,created,expiry,last_used,shared,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                  (cred["id"], cred["name"], cred["type"], cred["owner"], cred["system"], cred["env"], cred["scope"],
                   cred["created"], cred["expiry"], cred["last_used"], cred["shared"], cred["status"]))
        c.commit()
    return {"stored": cred["id"], "name": cred["name"]}

@app.get("/credentials")
def list_credentials(): return {"credentials": rows()}

@app.get("/summary")
def summary(today: str = ""):
    creds = rows()
    active = [c for c in creds if c["status"] == "active"]
    f = findings(creds, today or None)
    counts = Counter(x["rule"] for x in f)
    deductions = [{"rule": r, "count": n, "per": DEDUCTIONS.get(r, 1), "points": n * DEDUCTIONS.get(r, 1)}
                  for r, n in sorted(counts.items(), key=lambda kv: -kv[1] * DEDUCTIONS.get(kv[0], 1))]
    def by(field, default=None): return dict(Counter((c[field] or default) for c in active))
    return {"total": len(creds), "active": len(active), "revoked": len(creds) - len(active),
            "by_owner": by("owner", "(ownerless)"), "by_system": by("system"),
            "by_env": by("env"), "by_type": by("type"),
            "unknown_last_used": sum(1 for c in active if not c["last_used"]),
            "findings": f,
            "coverage_score": None if not active else max(0, 100 - sum(d["points"] for d in deductions)),
            "deductions": deductions}
