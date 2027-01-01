"""GrantScope API v0.2.0 — mirrors src/lib.ts rules.

Removals (detach/remove/revoke/delete) are NEVER admin grants/escalations.
Bad rows are counted, re-imports deduped, secret fields stripped, unknown
dates stay unknown (never dormant).
"""
import csv, hashlib, io, json, os, re, sqlite3
from datetime import datetime, timezone
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

VERSION = "0.2.0"
app = FastAPI(title="GrantScope API", version=VERSION)
DB = os.environ.get("GRANTSCOPE_DB", "grantscope.db")


def conn():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row
    c.execute("""CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY, provider TEXT, time TEXT, actor TEXT,
        action TEXT, target TEXT, detail TEXT,
        source TEXT, imported_at TEXT, dedupe_key TEXT)""")
    cols = {r[1] for r in c.execute("PRAGMA table_info(events)")}
    for col in ("source", "imported_at", "dedupe_key"):
        if col not in cols:
            c.execute(f"ALTER TABLE events ADD COLUMN {col} TEXT")
    c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_events_dedupe ON events(dedupe_key)")
    return c


class ImportIn(BaseModel):
    text: str
    source: str = "api"


ADMIN = re.compile(r"AdministratorAccess|roles/owner|\"Owner\"|\bOwner\b|Global Administrator|PowerUserAccess|\bAdministrators\b|full-admin|root \(full account access\)", re.I)
ESC = re.compile(r"AttachUserPolicy|AttachRolePolicy|AttachGroupPolicy|AddUserToGroup|PutUserPolicy|PutRolePolicy|PutGroupPolicy|CreatePolicyVersion|SetDefaultPolicyVersion|PassRole|CreateAccessKey|UpdateAssumeRolePolicy|CreateLoginProfile|iam\.serviceAccounts\.actAs|setIamPolicy|roleAssignments/write|CreateUser|CreateRole", re.I)
PUBLIC = re.compile(r'"Principal"\s*:\s*"\*"|allUsers|allAuthenticatedUsers', re.I)
SECRET_KEY = re.compile(r"secret|password|passwd|private[_-]?key|access[_-]?key[_-]?(id|secret)?$|session[_-]?token|auth[_-]?token|credential|api[_-]?key", re.I)


def strip_secrets(v):
    if isinstance(v, list):
        return [strip_secrets(x) for x in v]
    if isinstance(v, dict):
        return {k: strip_secrets(val) for k, val in v.items()
                if not (SECRET_KEY.search(k) and not re.search(r"access[_-]?key[_-]?(active|last|rotated)", k, re.I))}
    return v


def redact(t):
    t = re.sub(r"\b(AKIA|ASIA)[A-Z0-9]{16}\b", "[redacted-key-id]", str(t or ""))
    return re.sub(r"((?:secret|password|token|api[_-]?key)\s*[:=]\s*)[^\s\"',}]+", r"\1[redacted]", t, flags=re.I)


def detail_of(v):
    return redact(json.dumps(strip_secrets(v or {})))


def is_removal(action, detail=""):
    a = str(action or "")
    if re.search(r"detach|remove|revoke|delete|deactivate|disable|unassign", a, re.I):
        return True
    if re.search(r"setiampolicy", a, re.I) and re.search(r'"action"\s*:\s*"REMOVE"', detail or "", re.I) \
            and not re.search(r'"action"\s*:\s*"ADD"', detail or "", re.I):
        return True
    return False


def parse_report(text, source="api"):
    """Return (events, skipped, errors). Bad rows counted, never silent."""
    t = (text or "").strip(); events, errors, skipped = [], [], 0
    if not t:
        return events, 0, ["Empty import — nothing to parse."]
    imported_at = datetime.now(timezone.utc).isoformat()

    def mk(provider, time, actor, action, target, detail):
        return dict(provider=provider, time=str(time or ""), actor=str(actor or ""),
                    action=str(action or ""), target=str(target or ""),
                    detail=redact(detail), source=source, imported_at=imported_at)

    if t[:1] in "[{":
        try:
            j = json.loads(t)
        except Exception as e:
            return events, 1, [f"Invalid JSON (not parsed as CSV): {e}"]
        if isinstance(j, dict) and isinstance(j.get("Records"), list):
            for i, r in enumerate(j["Records"]):
                if not isinstance(r, dict) or not r.get("eventName"):
                    skipped += 1; errors.append(f"Row {i+1} skipped: missing eventName"); continue
                rp = r.get("requestParameters") or {}
                events.append(mk("AWS", r.get("eventTime"),
                                 (r.get("userIdentity") or {}).get("arn") or (r.get("userIdentity") or {}).get("userName", ""),
                                 r.get("eventName"),
                                 rp.get("userName") or rp.get("roleName") or rp.get("groupName") or rp.get("policyArn", ""),
                                 detail_of(rp)))
            return events, skipped, errors
        arr = j if isinstance(j, list) else (j.get("entries") or j.get("value") if isinstance(j, dict) else None)
        if not isinstance(arr, list):
            return events, 1, ["JSON shape not recognised (expected CloudTrail Records, GCP entries, Azure value, or an array)."]
        for i, r in enumerate(arr):
            if not isinstance(r, dict):
                skipped += 1; errors.append(f"Row {i+1} skipped: not an object"); continue
            if r.get("protoPayload"):
                p = r["protoPayload"]
                if not p.get("methodName"):
                    skipped += 1; errors.append(f"Row {i+1} skipped: missing protoPayload.methodName"); continue
                events.append(mk("GCP", r.get("timestamp"),
                                 (p.get("authenticationInfo") or {}).get("principalEmail", ""),
                                 p.get("methodName"), p.get("resourceName", ""),
                                 detail_of(p.get("request") or p.get("serviceData") or {})))
            elif r.get("operationName") or r.get("caller"):
                op = r.get("operationName")
                action = op.get("value", "") if isinstance(op, dict) else (op or "")
                if not action:
                    skipped += 1; errors.append(f"Row {i+1} skipped: missing operationName"); continue
                events.append(mk("Azure", r.get("eventTimestamp") or r.get("time"), r.get("caller", ""),
                                 action, r.get("resourceId", ""),
                                 detail_of(r.get("properties") or r.get("authorization") or {})))
            else:
                action = r.get("action") or r.get("eventName") or r.get("method")
                if not action:
                    skipped += 1; errors.append(f"Row {i+1} skipped: missing action/eventName"); continue
                events.append(mk("CSV", r.get("time") or r.get("timestamp") or r.get("eventTime"),
                                 r.get("actor") or r.get("caller") or r.get("principal", ""), action,
                                 r.get("target") or r.get("resource", ""), detail_of(r)))
        return events, skipped, errors
    rows = [r for r in csv.reader(io.StringIO(t)) if any(c.strip() for c in r)]
    if len(rows) < 2:
        return events, len(rows), ["CSV needs a header row plus at least one data row."]
    head = [h.strip().lower() for h in rows[0]]

    def idx(names):
        return next((head.index(n) for n in names if n in head), -1)

    ti, ai, ac, ta, pr = (idx(["time", "timestamp", "eventtime", "event_time"]),
                          idx(["actor", "caller", "principal", "user", "arn"]),
                          idx(["action", "eventname", "event_name", "method", "operation"]),
                          idx(["target", "resource", "resourceid"]), idx(["provider", "cloud"]))
    data = rows[1:]
    if ac < 0:
        return events, len(data), [f"CSV header has no action/eventName column (found: {', '.join(head)}); {len(data)} row(s) skipped."]
    for i, c in enumerate(data):
        get = lambda k: c[k] if 0 <= k < len(c) else ""
        if not get(ac).strip():
            skipped += 1; errors.append(f"Row {i+2} skipped: empty action"); continue
        provider = ("GCP" if re.search(r"gcp|google", get(pr), re.I) else
                    "Azure" if re.search(r"azure", get(pr), re.I) else
                    "AWS" if re.search(r"aws", get(pr), re.I) else "CSV") if pr >= 0 else "CSV"
        detail = " ".join(f"{h}={get(k)}" for k, h in enumerate(head) if not SECRET_KEY.search(h))
        events.append(mk(provider, get(ti), get(ai), get(ac), get(ta), detail))
    return events, skipped, errors


def parse(text, source="api"):
    return parse_report(text, source)[0]


def findings(events):
    out = []
    for e in events:
        blob = f"{e['action']} {e['target']} {e['detail']}"
        base = dict(actor=e["actor"], target=e["target"])
        if is_removal(e["action"], e["detail"]):
            out.append(dict(severity="LOW", title=f"Access removed: {e['action']}", **base))
            continue
        if ADMIN.search(blob):
            out.append(dict(severity="HIGH", title=f"Admin-level grant: {e['action']}", **base))
        elif ESC.search(e["action"]):
            out.append(dict(severity="HIGH", title=f"Privilege-escalation path: {e['action']}", **base))
        if PUBLIC.search(blob):
            out.append(dict(severity="HIGH", title="Public principal in policy", **base))
        if re.search(r"CreateAccessKey", e["action"], re.I) and e["target"] and e["actor"] and e["target"] not in e["actor"]:
            out.append(dict(severity="MEDIUM", title="Access key created for another principal", **base))
    rank = {"HIGH": 0, "MEDIUM": 1, "LOW": 2}
    return sorted(out, key=lambda f: rank[f["severity"]])


# ---- Snapshot side: credential report + get-account-authorization-details ----
UNKNOWN_DATE = re.compile(r"^(n/a|no_information|not_supported|none|unknown|-)?$", re.I)


def known_date(v):
    t = str(v or "").strip()
    if UNKNOWN_DATE.match(t):
        return None
    try:
        return datetime.fromisoformat(t.replace("Z", "+00:00")).isoformat()
    except ValueError:
        return None


def _policy_admin(doc):
    if isinstance(doc, str):
        from urllib.parse import unquote
        for cand in (unquote(doc), doc):
            try:
                doc = json.loads(cand); break
            except Exception:
                doc = None
    if not isinstance(doc, dict):
        return False
    stmts = doc.get("Statement") or []
    if isinstance(stmts, dict):
        stmts = [stmts]
    for st in stmts:
        actions = st.get("Action") if isinstance(st.get("Action"), list) else [st.get("Action")]
        resources = st.get("Resource") if isinstance(st.get("Resource"), list) else [st.get("Resource")]
        if re.search(r"allow", str(st.get("Effect", "")), re.I) and \
                any(a in ("*", "*:*") for a in actions) and any(r == "*" for r in resources):
            return True
    return False


def parse_grants_report(text, source="api"):
    t = (text or "").strip(); grants, errors, skipped = [], [], 0
    imported_at = datetime.now(timezone.utc).isoformat()

    def mk(principal, role, last_active=None, kind=None, note=None):
        grants.append(dict(principal=str(principal).strip(), role=str(role).strip(),
                           lastActive=last_active, kind=kind, note=note,
                           source=source, importedAt=imported_at))

    if not t:
        return grants, 0, ["Empty import — nothing to parse."]
    if t[:1] in "[{":
        try:
            j = json.loads(t)
        except Exception as e:
            return grants, 1, [f"Invalid JSON: {e}"]
        if isinstance(j, dict) and any(k in j for k in ("UserDetailList", "GroupDetailList", "RoleDetailList", "Policies")):
            def attached(owner, kind, lst):
                nonlocal skipped
                for p in lst or []:
                    name = (p or {}).get("PolicyName") or (p or {}).get("PolicyArn")
                    if not name:
                        skipped += 1; errors.append(f"{owner}: attached policy with no name/ARN skipped"); continue
                    mk(owner, name, kind=kind)

            def inline(owner, kind, lst):
                nonlocal skipped
                for p in lst or []:
                    name = (p or {}).get("PolicyName")
                    if not name:
                        skipped += 1; errors.append(f"{owner}: inline policy with no name skipped"); continue
                    admin = _policy_admin((p or {}).get("PolicyDocument"))
                    mk(owner, f"inline:{name}" + (" (full-admin: Action * on *)" if admin else ""), kind=kind)
            for u in j.get("UserDetailList") or []:
                name = (u or {}).get("UserName") or (u or {}).get("Arn")
                if not name:
                    skipped += 1; errors.append("UserDetailList entry with no UserName/Arn skipped"); continue
                attached(name, "user", u.get("AttachedManagedPolicies"))
                inline(name, "user", u.get("UserPolicyList"))
                for g in u.get("GroupList") or []:
                    mk(name, f"group:{g}", kind="user")
                if not (u.get("AttachedManagedPolicies") or u.get("UserPolicyList") or u.get("GroupList")):
                    mk(name, "(no policies or groups — role unknown)", kind="user")
            for g in j.get("GroupDetailList") or []:
                if not (g or {}).get("GroupName"):
                    skipped += 1; errors.append("GroupDetailList entry with no GroupName skipped"); continue
                attached(f"group:{g['GroupName']}", "group", g.get("AttachedManagedPolicies"))
                inline(f"group:{g['GroupName']}", "group", g.get("GroupPolicyList"))
            for r in j.get("RoleDetailList") or []:
                if not (r or {}).get("RoleName"):
                    skipped += 1; errors.append("RoleDetailList entry with no RoleName skipped"); continue
                attached(f"role:{r['RoleName']}", "role", r.get("AttachedManagedPolicies"))
                inline(f"role:{r['RoleName']}", "role", r.get("RolePolicyList"))
            for p in j.get("Policies") or []:
                name = (p or {}).get("PolicyName") or (p or {}).get("Arn")
                if not name:
                    skipped += 1; errors.append("Policies entry with no PolicyName/Arn skipped"); continue
                vers = p.get("PolicyVersionList") or []
                default = next((v for v in vers if v.get("IsDefaultVersion")), vers[0] if vers else {})
                admin = _policy_admin(default.get("Document"))
                mk(f"policy:{name}", "full-admin policy (Action * on *)" if admin
                   else "managed policy (document checked: not */*)", kind="policy")
            return _dedupe_grants(grants), skipped, errors
        arr = j if isinstance(j, list) else (j.get("grants") if isinstance(j, dict) else None)
        if not isinstance(arr, list):
            return grants, 1, ["JSON shape not recognised (expected grants array or get-account-authorization-details)."]
        for i, r in enumerate(arr):
            principal = (r or {}).get("principal") or (r or {}).get("user") or (r or {}).get("email")
            role = (r or {}).get("role") or (r or {}).get("policy") or (r or {}).get("access")
            if not principal or not role:
                skipped += 1; errors.append(f"Row {i+1} skipped: missing principal or role"); continue
            mk(principal, role, known_date(r.get("lastActive") or r.get("last_active") or r.get("lastLogin")))
        return _dedupe_grants(grants), skipped, errors
    rows = [r for r in csv.reader(io.StringIO(t)) if any(c.strip() for c in r)]
    if len(rows) < 2:
        return grants, len(rows), ["CSV needs a header row plus at least one data row."]
    head = [h.strip().lower() for h in rows[0]]; data = rows[1:]
    if "user" in head and any(h.startswith("access_key_1") for h in head):
        col = lambda n: head.index(n) if n in head else -1
        for i, c in enumerate(data):
            get = lambda n: c[col(n)] if 0 <= col(n) < len(c) else ""
            user = get("user").strip()
            if not user:
                skipped += 1; errors.append(f"Row {i+2} skipped: empty user"); continue
            dates = [known_date(get(n)) for n in
                     ("password_last_used", "access_key_1_last_used_date", "access_key_2_last_used_date")]
            dates = [d for d in dates if d]
            last = max(dates) if dates else None  # unknown stays unknown, never dormant
            role = "root (full account access)" if "<root_account>" in user else \
                "(role unknown — credential report has no role data)"
            mk(user, role, last, kind="user",
               note=f"password_enabled={get('password_enabled') or 'unknown'} · mfa_active={get('mfa_active') or 'unknown'}")
        return _dedupe_grants(grants), skipped, errors
    pi = next((head.index(n) for n in ("principal", "user", "email") if n in head), -1)
    ri = next((head.index(n) for n in ("role", "policy", "access") if n in head), -1)
    li = next((head.index(n) for n in ("lastactive", "last_active", "lastlogin", "last_login") if n in head), -1)
    if pi < 0 or ri < 0:
        return grants, len(data), [f"CSV header needs principal/user and role/policy columns (found: {', '.join(head)}); {len(data)} row(s) skipped."]
    for i, c in enumerate(data):
        principal = c[pi].strip() if pi < len(c) else ""
        role = c[ri].strip() if ri < len(c) else ""
        if not principal or not role:
            skipped += 1; errors.append(f"Row {i+2} skipped: missing principal or role"); continue
        mk(principal, role, known_date(c[li]) if 0 <= li < len(c) else None)
    return _dedupe_grants(grants), skipped, errors


def _dedupe_grants(grants):
    seen, out = set(), []
    for g in grants:
        k = (g["principal"].lower(), g["role"].lower())
        if k not in seen:
            seen.add(k); out.append(g)
    return out


def diff_grants(before, after, now=None):
    now = now or datetime.now(timezone.utc)
    key = lambda g: (g["principal"].lower(), g["role"].lower())
    b = {key(g): g for g in _dedupe_grants(before)}
    a = {key(g): g for g in _dedupe_grants(after)}
    added = [g for k, g in a.items() if k not in b]
    removed = [g for k, g in b.items() if k not in a]
    dormant, unknown = [], []
    for g in a.values():
        d = known_date(g.get("lastActive"))
        if d is None:
            unknown.append(g)
        elif (now - datetime.fromisoformat(d)).days > 90:
            dormant.append(g)
    return dict(added=added, removed=removed, dormant=dormant, dormantUnknown=unknown,
                adminAdded=[g for g in added if ADMIN.search(g["role"])])


@app.get("/health")
def health():
    return {"ok": True, "service": "grantscope", "version": VERSION}


@app.post("/import")
def import_logs(body: ImportIn):
    events, skipped, errors = parse_report(body.text, body.source)
    if not events:
        raise HTTPException(422, {"message": "No events parsed", "skipped": skipped, "errors": errors})
    c = conn(); imported = duplicates = 0
    for e in events:
        key = hashlib.sha256("|".join(
            str(e[k]).strip().lower() for k in ("provider", "time", "actor", "action", "target", "detail")
        ).encode()).hexdigest()
        cur = c.execute(
            "INSERT OR IGNORE INTO events(provider,time,actor,action,target,detail,source,imported_at,dedupe_key)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            (e["provider"], e["time"], e["actor"], e["action"], e["target"], e["detail"],
             e["source"], e["imported_at"], key))
        if cur.rowcount:
            imported += 1
        else:
            duplicates += 1
    c.commit(); c.close()
    return {"imported": imported, "duplicates": duplicates, "skipped": skipped, "errors": errors,
            "provider": events[0]["provider"], "findings": findings(events)}


@app.post("/snapshot")
def snapshot(body: ImportIn):
    grants, skipped, errors = parse_grants_report(body.text, body.source)
    if not grants:
        raise HTTPException(422, {"message": "No snapshot rows parsed", "skipped": skipped, "errors": errors})
    d = diff_grants([], grants)
    return {"grants": grants, "skipped": skipped, "errors": errors,
            "admin": [g for g in grants if ADMIN.search(g["role"])],
            "dormant": d["dormant"], "dormantUnknown": d["dormantUnknown"]}


@app.get("/events")
def list_events():
    c = conn()
    rows = [dict(r) for r in c.execute("SELECT * FROM events ORDER BY id DESC LIMIT 500")]
    c.close(); return rows


@app.get("/findings")
def list_findings():
    c = conn(); rows = [dict(r) for r in c.execute("SELECT * FROM events")]; c.close()
    return findings(rows)
