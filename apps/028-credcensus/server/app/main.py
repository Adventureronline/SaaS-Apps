"""CredCensus API — credential metadata census. Secret VALUES are refused, never stored. Zero LLM calls.

Mirrors the app core (src/lib.ts): secret-field/value refusal in every field,
impossible dates rejected, non-admin not flagged, coverage scaled by census
size, dedupe/upsert, edit-in-place, sample labelling/purge, AWS IAM
credential-report and GCP service-account-keys metadata import, backup
export/restore round-trip.
"""
import csv, io, re, uuid
from collections import Counter
from datetime import date
from fastapi import FastAPI, HTTPException, Request
from .db import conn, init

VERSION = "0.2.0"
app = FastAPI(title="CredCensus API", version=VERSION)
init()

SECRET_PATTERNS = [
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "private key block"),
    (r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}", "sk_live_/sk_test_ secret key"),
    (r"\bwhsec_[A-Za-z0-9]{8,}", "webhook signing secret"),
    (r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}", "sk- API key"),
    (r"\bgh[pousr]_[A-Za-z0-9]{20,}", "GitHub token"),
    (r"\bgithub_pat_[A-Za-z0-9_]{20,}", "GitHub fine-grained token"),
    (r"\bglpat-[A-Za-z0-9_-]{16,}", "GitLab token"),
    (r"\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b", "AWS access key id"),
    (r"(?i)\bBearer\s+[A-Za-z0-9._-]{16,}", "Bearer token"),
    (r"\bxox[baprs]-[A-Za-z0-9-]{10,}", "Slack token"),
    (r"\bAIza[0-9A-Za-z_-]{20,}", "Google API key"),
    (r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", "JWT"),
    (r"(?i)\b(?:password|passwd|api[_-]?key|access[_-]?token|client[_-]?secret|secret[_-]?key)\s*=\s*\S{6,}", "secret assignment (name=value)"),
    (r"(?i)\b[a-z][a-z0-9+.-]*://[^\s/:@]+:[^\s/@]{4,}@", "URL with embedded password"),
]
# Exact field names that hold a secret by definition. Metadata lookalikes
# (password_enabled, password_last_used, private_key_id) are NOT in this set.
SECRET_FIELDS = {"value", "secret", "secret_value", "password", "passwd", "pwd", "password_value",
                 "api_key", "apikey", "api_secret", "access_token", "refresh_token", "id_token",
                 "auth_token", "session_token", "token", "token_value", "private_key", "privatekey",
                 "secret_key", "client_secret", "credential_value", "key_value", "signing_key",
                 "encryption_key", "access_key", "secret_access_key", "aws_secret_access_key",
                 "shared_secret"}
PLACEHOLDER = re.compile(r"^(n/a|na|none|null|-|false|no|not_supported|no_information)$", re.I)

def looks_like_secret(value):
    v = (value or "").strip()
    if not v: return None
    for pat, label in SECRET_PATTERNS:
        if re.search(pat, v): return label
    for raw_tok in re.split(r"[\s,;]+", v):
        tok = raw_tok.strip("\"'([{<)]}>")
        if not tok: continue
        if re.fullmatch(r"[0-9a-fA-F]{32,}", tok): return "hex token (≥32 chars)"
        if len(tok) >= 32 and re.fullmatch(r"[A-Za-z0-9_-]+", tok) and ("-" in tok or "_" in tok):
            segs = re.split(r"[-_]+", tok)
            if max(len(s) for s in segs) >= 16 and (re.search(r"[0-9]", tok) or re.search(r"[A-Z]", tok)):
                return "long token with -/_ segments"
            if sum(1 for s in segs if len(s) >= 12) >= 2 and re.search(r"[0-9]", tok) and re.search(r"[a-zA-Z]", tok):
                return "long token with -/_ segments"
        if len(tok) >= 32 and re.fullmatch(r"[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){2,}", tok) \
                and any(len(s) >= 16 for s in tok.split(".")):
            return "long dotted token"
        if len(tok) >= 32 and re.fullmatch(r"[A-Za-z0-9+/=_-]+", tok) \
                and re.search(r"[a-z]", tok) and re.search(r"[A-Z]", tok) and re.search(r"[0-9]", tok):
            return "long high-entropy token"
    return None

def secret_in_fields(fields):
    def walk(obj, path):
        if obj is None: return None
        if isinstance(obj, list):
            for x in obj:
                hit = walk(x, path)
                if hit: return hit
            return None
        if isinstance(obj, dict):
            for k, v in obj.items():
                key = re.sub(r"[\s-]+", "_", str(k).strip().lower())
                if key == "private_key_id": continue  # identifier, truncated on import, never stored as-is
                if key in SECRET_FIELDS:
                    s = v.strip() if isinstance(v, str) else ("" if v is None else str(v))
                    if s and not PLACEHOLDER.match(s):
                        return f'field "{k}" holds a secret value'
                    continue
                hit = walk(v, k)
                if hit: return hit
            return None
        if isinstance(obj, str):
            hit = looks_like_secret(obj)
            if hit: return f'{hit} in field "{path}"'
        return None
    return walk(fields, "")

def safe(s):
    return "[redacted: secret-shaped value]" if looks_like_secret(s or "") else (s or "")

ALIASES = {"name": ["name", "credential", "credential_name", "id", "credential_id", "key_name", "title"],
 "type": ["type", "credential_type", "kind"], "owner": ["owner", "owned_by", "team", "assignee"],
 "system": ["system", "service", "system_service", "provider", "platform", "app", "application"],
 "env": ["environment", "env"], "scope": ["scope", "permissions", "permission", "access", "role"],
 "created": ["created", "created_date", "created_at", "issued", "issued_date"],
 "expiry": ["expiry", "expires", "expiry_date", "expiration", "expires_at", "valid_until"],
 "last_used": ["last_used", "last_used_date", "last_seen", "last_active", "lastused"],
 "shared": ["shared", "is_shared"], "status": ["status", "state"],
 "sample": ["sample", "is_sample", "data_source"], "source": ["source", "import_source"],
 "imported_at": ["imported_at", "importedat"]}

def pick(raw, field):
    keys = {re.sub(r"[\s-]+", "_", str(k).strip().lower()): k for k in raw}
    for a in ALIASES[field]:
        if a in keys and str(raw[keys[a]] or "").strip(): return str(raw[keys[a]]).strip()
    return ""

def parse_date_field(s):
    """(date, impossible). Impossible ISO dates are rejected, never rolled over."""
    m = re.match(r"(\d{4}-\d{2}-\d{2})", (s or "").strip())
    if not m: return "", False
    try:
        date.fromisoformat(m.group(1)); return m.group(1), False
    except ValueError:
        return "", True

def date_or_empty(s): return parse_date_field(s)[0]

class Reject(Exception):
    def __init__(self, detail, secret=False):
        self.detail, self.secret = detail, secret

def normalize(raw, source="manual"):
    secret = secret_in_fields(raw)
    if secret:
        raise Reject(f"Secret value refused ({secret}) — CredCensus stores metadata only, never the secret itself.", secret=True)
    name = pick(raw, "name")
    if not name: raise Reject("Missing credential name/id.")
    for f in ("created", "expiry", "last_used"):
        v = pick(raw, f)
        if v and parse_date_field(v)[1]:
            raise Reject(f'Impossible date "{v}" in {f} — rejected, not rolled over. Fix the date and re-import.')
    t = re.sub(r"[\s_]+", "-", pick(raw, "type").lower())
    t = {"apikey": "api-key", "api": "api-key", "certificate": "cert", "tls-cert": "cert", "x509": "cert",
         "ssh": "ssh-key", "keypair": "ssh-key", "sa": "service-account", "serviceaccount": "service-account",
         "passwd": "password", "pwd": "password"}.get(t, t or "other")
    e = pick(raw, "env").lower()
    e = {"production": "prod", "live": "prod", "stage": "staging", "preprod": "staging", "pre-prod": "staging",
         "uat": "staging", "development": "dev", "test": "dev", "sandbox": "dev"}.get(e, e or "unknown")
    return {"id": uuid.uuid4().hex[:10], "name": name, "type": t, "owner": pick(raw, "owner"),
            "system": pick(raw, "system") or "unknown", "env": e, "scope": pick(raw, "scope"),
            "created": date_or_empty(pick(raw, "created")), "expiry": date_or_empty(pick(raw, "expiry")),
            "last_used": date_or_empty(pick(raw, "last_used")),
            "shared": 1 if re.fullmatch(r"(?i)yes|true|1|y|shared", pick(raw, "shared")) else 0,
            "status": "revoked" if re.search(r"revoked|disabled|deleted|inactive", pick(raw, "status").lower()) else "active",
            "sample": 1 if re.fullmatch(r"(?i)yes|true|1|sample", pick(raw, "sample")) else 0,
            "source": pick(raw, "source") or source,
            "imported_at": date_or_empty(pick(raw, "imported_at")) or date.today().isoformat()}

COLS = ("id", "name", "type", "owner", "system", "env", "scope", "created", "expiry",
        "last_used", "shared", "status", "sample", "source", "imported_at")

def rows():
    with conn() as c:
        return [dict(r) for r in c.execute("SELECT * FROM credentials").fetchall()]

def cred_key(c):
    return "|".join((c["name"].strip().lower(), c["system"].strip().lower(), c["env"].strip().lower()))

def upsert(cred):
    """Dedupe/upsert on name+system+env; sample never mixes with real data.
    Returns (action, purged_sample, dropped_sample)."""
    existing = rows()
    real = [c for c in existing if not c.get("sample")]
    with conn() as c:
        purged = dropped = 0
        if cred["sample"] and real:
            return "dropped-sample", 0, 1
        if not cred["sample"] and len(real) < len(existing):
            c.execute("DELETE FROM credentials WHERE sample=1")
            purged = len(existing) - len(real)
            existing = real
        match = next((x for x in existing if cred_key(x) == cred_key(cred)
                      and bool(x.get("sample")) == bool(cred["sample"])), None)
        if match:
            cred = {**cred, "id": match["id"]}
            c.execute(f"UPDATE credentials SET {','.join(k + '=?' for k in COLS[1:])} WHERE id=?",
                      tuple(cred[k] for k in COLS[1:]) + (cred["id"],))
            c.commit(); return "updated", purged, dropped
        c.execute(f"INSERT INTO credentials({','.join(COLS)}) VALUES({','.join('?' * len(COLS))})",
                  tuple(cred[k] for k in COLS))
        c.commit(); return "added", purged, dropped

# Admin/wildcard scope: bare "*" / "*:*" / "s3:*" flags; "arn:…:bucket/*" and
# "*.example.com" do not; "non-admin" / "not admin" / "no admin access" do not.
def is_admin_scope(scope):
    s = " " + (scope or "").lower() + " "
    s = re.sub(r"\b(non|not|no|without)[\s-]?(an?\s+)?admin(istrator)?(\s+access)?\b", " ", s)
    s = re.sub(r"\badmin(istrator)?\s*[:=]\s*(false|no|none)\b", " ", s)
    if re.search(r"administratoraccess|poweruseraccess", s): return True
    if re.search(r"\b(admin|administrator|sysadmin|superuser|root)\b", s): return True
    if re.search(r"\bfull[\s-]?access\b|\ball[\s-]?access\b", s): return True
    for tok in re.split(r"[\s,;]+", s):
        if tok in ("*", "*:*"): return True
        if re.fullmatch(r"[a-z0-9-]+:\*", tok) or re.fullmatch(r"\*:[a-z0-9-]+", tok): return True
    return False

# Coverage scaled by census size: score = 100 - sum(weight * count/active),
# weights sum to 100. Same proportions score the same at any census size.
WEIGHTS = {"expired": 20, "admin-scope": 15, "ownerless": 15, "shared": 10, "prod-no-expiry": 10,
           "unused": 8, "duplicate-name": 8, "expiring-soon": 7, "no-created-date": 7}
DEDUCTIONS = WEIGHTS

def findings(creds, today=None):
    today = today or date.today().isoformat()
    active = [c for c in creds if c["status"] == "active"]
    out, by_name = [], {}
    for c in active: by_name.setdefault(c["name"].lower(), []).append(c)
    def days(a, b): return (date.fromisoformat(b) - date.fromisoformat(a)).days
    for c in active:
        def add(rule, sev, reason): out.append({"cred_id": c["id"], "name": safe(c["name"]), "rule": rule, "severity": sev, "reason": reason})
        if not c["owner"]: add("ownerless", "high", f'No owner recorded — nobody is accountable for "{safe(c["name"])}" ({safe(c["system"])}, {c["env"]}).')
        if c["expiry"] and c["expiry"] < today: add("expired", "high", f'Expired {c["expiry"]} ({days(c["expiry"], today)}d ago) but still marked active.')
        elif c["expiry"] and days(today, c["expiry"]) <= 30: add("expiring-soon", "medium", f'Expires {c["expiry"]} (in {days(today, c["expiry"])}d) — rotation/reissue needs an owner and a date.')
        if c["last_used"] and days(c["last_used"], today) > 90: add("unused", "medium", f'Last used {c["last_used"]} ({days(c["last_used"], today)}d ago) — unused >90 days, candidate to revoke.')
        if is_admin_scope(c["scope"]): add("admin-scope", "high", f'Scope "{safe(c["scope"])}" grants admin/wildcard access — blast radius is the whole {safe(c["system"])}.')
        if c["shared"]: add("shared", "medium", f'Marked shared — more than one person/service uses "{safe(c["name"])}", so revoking it breaks unknown dependents.')
        if c["env"] == "prod" and not c["expiry"]: add("prod-no-expiry", "medium", "Production credential with no expiry date — it lives forever unless someone remembers it.")
        systems = sorted({d["system"] for d in by_name.get(c["name"].lower(), [])})
        if len(systems) > 1: add("duplicate-name", "medium", f'Name "{safe(c["name"])}" also exists on {", ".join(safe(s) for s in systems if s != c["system"])} — same name across systems invites mix-ups and missed revocation.')
        if not c["created"]: add("no-created-date", "low", f'No created date recorded — age of "{safe(c["name"])}" is unknown.')
    sev = {"high": 0, "medium": 1, "low": 2}
    return sorted(out, key=lambda x: (sev[x["severity"]], x["name"]))

def coverage(creds, today=None):
    active = [c for c in creds if c["status"] == "active"]
    if not active: return None, []
    counts = Counter(x["rule"] for x in findings(creds, today))
    deductions = [{"rule": r, "count": n, "per": WEIGHTS.get(r, 1),
                   "share": round(n / len(active) * 100, 1),
                   "points": round(WEIGHTS.get(r, 1) * n / len(active), 1)}
                  for r, n in counts.items()]
    deductions.sort(key=lambda d: -d["points"])
    score = max(0.0, round(100 - sum(WEIGHTS.get(r, 1) * n / len(active) for r, n in counts.items()), 1))
    return score, deductions

# --- Provider metadata import ---------------------------------------------
def truthy(s): return bool(re.fullmatch(r"(?i)true|yes|1", (s or "").strip()))

def iam_report_to_raw(report_rows):
    raw, skipped, errors = [], 0, []
    for r in report_rows:
        def get(k):
            key = next((x for x in r if re.sub(r"[\s-]+", "_", x.strip().lower()) == k), None)
            return str(r[key] or "").strip() if key else ""
        user = get("user") or "(unknown user)"
        is_root = user == "<root_account>"
        owner = "" if is_root else user
        scope = "AdministratorAccess (root account)" if is_root else ""
        made = 0
        if truthy(get("password_enabled")):
            raw.append({"name": f"{user} console password", "type": "password", "owner": owner,
                        "system": "AWS IAM", "environment": "unknown",
                        "scope": scope or f"console password{', MFA active' if truthy(get('mfa_active')) else ', MFA NOT active'}",
                        "created": date_or_empty(get("user_creation_time")),
                        "last_used": date_or_empty(get("password_last_used")),
                        "status": "active", "source": "aws-iam-credential-report"}); made += 1
        for n in (1, 2):
            active, rotated = get(f"access_key_{n}_active"), get(f"access_key_{n}_last_rotated")
            if truthy(active) or (rotated and not PLACEHOLDER.match(rotated)):
                raw.append({"name": f"{user} access key {n}", "type": "api-key", "owner": owner,
                            "system": "AWS IAM", "environment": "unknown",
                            "scope": scope or ("access key (active)" if truthy(active) else "access key (inactive — can be reactivated)"),
                            "created": date_or_empty(rotated),
                            "last_used": date_or_empty(get(f"access_key_{n}_last_used_date")),
                            "status": "active", "source": "aws-iam-credential-report"}); made += 1
            cert_active, cert_rotated = get(f"cert_{n}_active"), get(f"cert_{n}_last_rotated")
            if truthy(cert_active) or (cert_rotated and not PLACEHOLDER.match(cert_rotated)):
                raw.append({"name": f"{user} signing certificate {n}", "type": "cert", "owner": owner,
                            "system": "AWS IAM", "environment": "unknown", "scope": scope,
                            "created": date_or_empty(cert_rotated),
                            "status": "active", "source": "aws-iam-credential-report"}); made += 1
        if not made:
            skipped += 1
            if len(errors) < 8: errors.append(f'IAM user "{user}" has no password, access key or certificate in the report — nothing to census.')
    return raw, skipped, errors

def gcp_key_to_raw(item):
    m = re.search(r"serviceAccounts/([^/]+)/keys/([A-Za-z0-9]+)", str(item.get("name") or ""))
    if m:
        email, kid = m.group(1), m.group(2)
        kind = " ".join(str(item.get(k) or "") for k in ("keyType", "keyOrigin")).strip()
        return {"name": f"{email} key …{kid[-8:]}", "type": "service-account", "owner": email,
                "system": "GCP IAM", "environment": "unknown",
                "scope": " ".join(x for x in [kind, str(item.get("keyAlgorithm") or "")] if x),
                "created": date_or_empty(str(item.get("validAfterTime") or "")),
                "expiry": date_or_empty(str(item.get("validBeforeTime") or "")),
                "status": "active", "source": "gcp-service-account-keys"}
    email = str(item.get("client_email") or "")
    if email and (item.get("private_key_id") or item.get("type") == "service_account" or item.get("project_id")):
        kid = str(item.get("private_key_id") or "")
        return {"name": f"{email} key{' …' + kid[-8:] if kid else ''}", "type": "service-account",
                "owner": email, "system": "GCP IAM", "environment": "unknown",
                "scope": f"project {item['project_id']}" if item.get("project_id") else "",
                "status": "active", "source": "gcp-service-account-keys"}
    return None

def parse_import_payload(payload):
    """Accept {credentials:[…]}, {keys:[…]} (GCP), a bare list/object, or
    {csv: "…"} (inventory or AWS IAM credential report). Returns
    (raw_rows, skipped, secret_rejected, errors, format)."""
    skipped = secret_rejected = 0
    errors = []
    if isinstance(payload, dict) and isinstance(payload.get("csv"), str):
        report = list(csv.DictReader(io.StringIO(payload["csv"])))
        keys = [re.sub(r"[\s-]+", "_", k.strip().lower()) for k in (report[0].keys() if report else [])]
        if "access_key_1_active" in keys or ("password_enabled" in keys and "user_creation_time" in keys):
            clean = []
            for r in report:
                secret = secret_in_fields(r)
                if secret:
                    skipped += 1; secret_rejected += 1
                    if len(errors) < 8: errors.append(f"Secret value refused ({secret}) — never stored.")
                else: clean.append(r)
            raw, sk, errs = iam_report_to_raw(clean)
            return raw, skipped + sk, secret_rejected, errors + errs, "aws-iam-credential-report"
        return report, 0, 0, [], "inventory"
    if isinstance(payload, list): items = payload
    elif isinstance(payload, dict):
        items = payload.get("keys") or payload.get("credentials") or payload.get("rows") or [payload]
    else: items = []
    items = [x for x in items if isinstance(x, dict)]
    gcp = [gcp_key_to_raw(x) for x in items]
    if items and any(gcp):
        raw = []
        for item, conv in zip(items, gcp):
            secret = secret_in_fields(item)
            if secret:
                skipped += 1; secret_rejected += 1
                if len(errors) < 8: errors.append(f"Secret value refused ({secret}) — import the GCP keys list (metadata), not the downloaded key file.")
            elif conv: raw.append(conv)
            else:
                skipped += 1
                if len(errors) < 8: errors.append("Row is not a recognisable GCP service-account key — skipped.")
        return raw, skipped, secret_rejected, errors, "gcp-service-account-keys"
    return items, 0, 0, [], "inventory"

@app.get("/health")
def health(): return {"ok": True, "app": "CredCensus", "version": VERSION, "llm_calls": 0}

@app.post("/credentials")
async def add_credential(request: Request):
    raw = await request.json()
    try:
        cred = normalize(raw if isinstance(raw, dict) else {})
    except Reject as r:
        raise HTTPException(422, r.detail)
    action, purged, dropped = upsert(cred)
    if action == "dropped-sample":
        raise HTTPException(422, "SAMPLE row dropped — sample never mixes with real data. Clear all first to restore a sample backup.")
    return {"stored": cred["id"], "name": cred["name"], "action": action, "purged_sample": purged}

@app.put("/credentials/{cred_id}")
async def edit_credential(cred_id: str, request: Request):
    raw = await request.json()
    existing = next((c for c in rows() if c["id"] == cred_id), None)
    if not existing: raise HTTPException(404, "That credential no longer exists — nothing edited.")
    try:
        cred = normalize(raw if isinstance(raw, dict) else {}, source=existing.get("source") or "manual")
    except Reject as r:
        raise HTTPException(422, r.detail)
    cred = {**cred, "id": cred_id, "sample": existing.get("sample") or 0,
            "source": existing.get("source") or cred["source"],
            "imported_at": existing.get("imported_at") or cred["imported_at"]}
    with conn() as c:
        c.execute(f"UPDATE credentials SET {','.join(k + '=?' for k in COLS[1:])} WHERE id=?",
                  tuple(cred[k] for k in COLS[1:]) + (cred_id,))
        c.commit()
    return {"stored": cred_id, "name": cred["name"], "action": "edited"}

@app.delete("/credentials/{cred_id}")
def delete_credential(cred_id: str):
    with conn() as c:
        cur = c.execute("DELETE FROM credentials WHERE id=?", (cred_id,))
        c.commit()
    if not cur.rowcount: raise HTTPException(404, "That credential no longer exists.")
    return {"deleted": cred_id}

@app.delete("/credentials")
def clear_all():
    with conn() as c:
        cur = c.execute("DELETE FROM credentials")
        c.commit()
    return {"cleared": cur.rowcount}

@app.post("/credentials/import")
async def import_credentials(request: Request):
    payload = await request.json()
    raw_rows, skipped, secret_rejected, errors, fmt = parse_import_payload(payload)
    added = updated = purged = dropped = 0
    for raw in raw_rows:
        try:
            cred = normalize(raw, source=fmt if fmt != "inventory" else "import")
        except Reject as r:
            skipped += 1
            if r.secret: secret_rejected += 1
            if len(errors) < 8: errors.append(r.detail)
            continue
        action, p, d = upsert(cred)
        purged += p; dropped += d
        if action == "added": added += 1
        elif action == "updated": updated += 1
    return {"format": fmt, "added": added, "updated": updated, "skipped": skipped,
            "secret_rejected": secret_rejected, "purged_sample": purged,
            "dropped_sample": dropped, "errors": errors}

@app.get("/credentials")
def list_credentials(): return {"credentials": rows()}

@app.get("/export")
def export_backup():
    creds = rows()
    return {"app": "CredCensus", "version": VERSION, "sample": any(c.get("sample") for c in creds),
            "credentials": [{k: (safe(v) if k in ("name", "owner", "system", "scope") else v)
                             for k, v in c.items() if k != "id"} for c in creds]}

@app.get("/summary")
def summary(today: str = ""):
    creds = rows()
    active = [c for c in creds if c["status"] == "active"]
    score, deductions = coverage(creds, today or None)
    def by(field, default=None): return dict(Counter((safe(c[field]) or default) for c in active))
    return {"total": len(creds), "active": len(active), "revoked": len(creds) - len(active),
            "sample": sum(1 for c in creds if c.get("sample")),
            "by_owner": by("owner", "(ownerless)"), "by_system": by("system"),
            "by_env": by("env"), "by_type": by("type"),
            "unknown_last_used": sum(1 for c in active if not c["last_used"]),
            "findings": findings(creds, today or None),
            "coverage_score": score, "deductions": deductions}
