"""OutputAutopsy API — mirrors the app's summary/repeat/aging logic.

Zero LLM calls. No API-key handling server-side: the optional AI draft is
bring-your-own-key in the client only, and key fields are rejected here.
v0.2: lifecycle transitions, edit/delete, upsert dedupe, strict dates,
backup export/import round-trip, provenance (source/checked_at), SAMPLE flag.
"""
import json, re, uuid
from collections import Counter
from datetime import date, datetime, timezone, timedelta
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from .db import conn, init, ph

APP_VERSION = "0.2.0"
app = FastAPI(title="OutputAutopsy API", version=APP_VERSION)

CATEGORIES = {"hallucination","pii-leak","toxic","wrong-action","format","cost-runaway"}
SEVERITIES = {"sev1","sev2","sev3","sev4"}
STATUSES = {"open","investigating","fixed","closed"}
SEV_WEIGHT = {"sev1":8,"sev2":4,"sev3":2,"sev4":1,"unknown":0}
ALLOWED_TRANSITIONS = {
    "open": {"investigating","fixed","closed"},
    "investigating": {"open","fixed","closed"},
    "fixed": {"closed","open","investigating"},
    "closed": {"open","investigating"},
    "unknown": {"open","investigating","fixed","closed"},
}
KEY_FIELDS = {"api_key","apikey","key","secret","access_token","auth_token",
              "token","password","authorization","private_key"}

class ActionItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str
    due: str = ""
    done: bool = False

def _users_unknown(v):
    """Negative / non-numeric users-affected is unknown (None), never 0."""
    if v is None or isinstance(v, bool):
        return None
    try:
        n = float(str(v).replace(",", "").strip())
    except Exception:
        return None
    return int(n) if n >= 0 else None

class IncidentIn(BaseModel):
    # extra="forbid" => an api_key/key field in the payload is rejected, never stored.
    # CamelCase aliases accept this app's own JSON backup rows verbatim.
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    id: str = ""
    date: str
    model: str = "unknown"
    prompt_summary: str = Field(default="", validation_alias="promptSummary")
    bad_output: str = Field(default="", validation_alias="badOutput")
    expected_output: str = Field(default="", validation_alias="expectedOutput")
    category: str = "unknown"
    severity: str = "unknown"
    users_affected: int | None = Field(default=None, validation_alias="usersAffected")
    detected_by: str = Field(default="", validation_alias="detectedBy")
    status: str = "unknown"
    root_cause: str = Field(default="", validation_alias="rootCause")
    fix: str = ""
    regression_test: str = Field(default="unknown", validation_alias="regressionTest")
    resolved_date: str = Field(default="", validation_alias="resolvedDate")
    action_items: list[ActionItem] = Field(default_factory=list, validation_alias="actionItems")
    link: str = ""
    source: str = ""
    checked_at: str = Field(default="", validation_alias="checkedAt")
    is_sample: bool = Field(default=False, validation_alias="isSample")

    @field_validator("users_affected", mode="before")
    @classmethod
    def _users(cls, v):
        return _users_unknown(v)

    # Accept snake_case too (populate_by_name covers the field name itself,
    # but a validation_alias replaces it — so normalise keys up front).
    @classmethod
    def from_any(cls, data: dict):
        camel = {"prompt_summary":"promptSummary","bad_output":"badOutput",
                 "expected_output":"expectedOutput","users_affected":"usersAffected",
                 "detected_by":"detectedBy","root_cause":"rootCause",
                 "regression_test":"regressionTest","resolved_date":"resolvedDate",
                 "action_items":"actionItems","checked_at":"checkedAt","is_sample":"isSample"}
        return cls(**{camel.get(k, k): v for k, v in data.items()})

class IncidentPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: str | None = None
    model: str | None = None
    prompt_summary: str | None = None
    bad_output: str | None = None
    expected_output: str | None = None
    category: str | None = None
    severity: str | None = None
    users_affected: int | None = None
    detected_by: str | None = None
    status: str | None = None
    root_cause: str | None = None
    fix: str | None = None
    regression_test: str | None = None
    resolved_date: str | None = None
    action_items: list[ActionItem] | None = None
    link: str | None = None
    source: str | None = None
    checked_at: str | None = None
    is_sample: bool | None = None

    @field_validator("users_affected", mode="before")
    @classmethod
    def _users(cls, v):
        return _users_unknown(v)

class TransitionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str
    today: str = ""

def norm_category(v): return v if v in CATEGORIES else "unknown"
def norm_severity(v):
    n = str(v or "").strip().lower().replace(" ", "-").replace("_", "-")
    if n in ("sev1","1","critical","fatal","highest","blocker","p1","urgent"): return "sev1"
    if n in ("sev2","2","high","error","major","p2"): return "sev2"
    if n in ("sev3","3","medium","med","warning","warn","minor","p3"): return "sev3"
    if n in ("sev4","4","low","lowest","info","trivial","p4"): return "sev4"
    return "unknown"
def norm_status(v):
    n = str(v or "").strip().lower().replace(" ", "-").replace("_", "-")
    if n in ("open","new","triggered","to-do","todo","unresolved","error","reopened"): return "open"
    if n in ("investigating","in-progress","in-review","triage","acknowledged","ack"): return "investigating"
    if n in ("fixed","resolved","mitigated"): return "fixed"
    if n in ("closed","done","success","completed"): return "closed"
    return "unknown"
def norm_yesno(v): return v if v in ("yes","no") else "unknown"

def parse_day(s):
    """Strict calendar date: 2027-02-31 is rejected, never rolled over."""
    try:
        return date.fromisoformat(str(s)[:10])
    except Exception:
        return None

def reject_key_fields(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k).strip().lower().replace("-", "_") in KEY_FIELDS:
                raise HTTPException(422, f"key field '{k}' rejected — keys never reach the server")
            reject_key_fields(v)
    elif isinstance(obj, list):
        for v in obj:
            reject_key_fields(v)

_SECRET_RES = [
    re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{8,}"),
]
def redact(text):
    out = str(text or "")
    for r in _SECRET_RES:
        out = r.sub("[redacted-key]", out)
    return out

@app.on_event("startup")
def startup(): init()

@app.get("/health")
def health(): return {"ok": True, "app": "OutputAutopsy", "version": APP_VERSION, "llm_calls": 0}

def to_row(body: IncidentIn):
    if parse_day(body.date) is None:
        raise HTTPException(422, "valid incident date required (impossible dates are rejected)")
    if body.resolved_date and parse_day(body.resolved_date) is None:
        raise HTTPException(422, "resolved_date must be a real calendar date or empty")
    return {
        "id": body.id.strip() or f"inc-{uuid.uuid4().hex[:8]}",
        "date": body.date[:10], "model": body.model.strip() or "unknown",
        "prompt_summary": body.prompt_summary, "bad_output": body.bad_output,
        "expected_output": body.expected_output,
        "category": norm_category(body.category), "severity": norm_severity(body.severity),
        "users_affected": body.users_affected, "detected_by": body.detected_by,
        "status": norm_status(body.status), "root_cause": body.root_cause,
        "fix": body.fix, "regression_test": norm_yesno(body.regression_test),
        "resolved_date": body.resolved_date[:10],
        "action_items": json.dumps([a.model_dump() for a in body.action_items]),
        "link": body.link, "source": body.source, "checked_at": body.checked_at,
        "is_sample": 1 if body.is_sample else 0,
    }

def get_row(incident_id):
    with conn() as c:
        r = c.execute(f"SELECT * FROM incidents WHERE id={ph()}", [incident_id]).fetchone()
    return dict(r) if r else None

def upsert(row):
    """Insert or update by id. Returns 'added' | 'updated' | 'skipped'."""
    existing = get_row(row["id"])
    cols = list(row.keys()); p = ph()
    if existing is None:
        with conn() as c:
            c.execute(f"INSERT INTO incidents({','.join(cols)}) VALUES({','.join([p]*len(cols))})",
                      [row[k] for k in cols])
        return "added"
    if all(str(existing.get(k) if existing.get(k) is not None else "") ==
           str(row[k] if row[k] is not None else "") for k in cols):
        return "skipped"
    assignments = ",".join(f"{k}={p}" for k in cols if k != "id")
    with conn() as c:
        c.execute(f"UPDATE incidents SET {assignments} WHERE id={p}",
                  [row[k] for k in cols if k != "id"] + [row["id"]])
    return "updated"

@app.post("/incidents")
def create_incident(body: IncidentIn):
    row = to_row(body)
    result = upsert(row)
    return {"stored": row["id"], "result": result,
            "category": row["category"], "severity": row["severity"]}

@app.post("/incidents/import")
async def import_incidents(request: Request):
    """Accept this app's backup ({incidents} or legacy {exportedIncidents})
    or a bare list. Upserts by id; reports added/updated/skipped."""
    payload = await request.json()
    reject_key_fields(payload)
    rows_in = payload if isinstance(payload, list) else (
        payload.get("incidents") or payload.get("exportedIncidents") or [])
    report = {"added": 0, "updated": 0, "skipped": 0}
    for raw in rows_in:
        if not isinstance(raw, dict):
            report["skipped"] += 1
            continue
        try:
            row = to_row(IncidentIn.from_any(raw))
        except HTTPException:
            report["skipped"] += 1
            continue
        except Exception:
            report["skipped"] += 1
            continue
        report[upsert(row)] += 1
    return report

def apply_transition(row, next_status, today_str=""):
    """Lifecycle move with resolved-date stamp/clear; 422 on bad moves."""
    nxt = norm_status(next_status)
    if nxt == "unknown" or nxt not in ALLOWED_TRANSITIONS.get(row["status"], set()):
        raise HTTPException(422, f"status cannot move {row['status']} -> {next_status}")
    today = parse_day(today_str) or date.today()
    row = dict(row)
    row["status"] = nxt
    if nxt in ("fixed", "closed"):
        if not parse_day(row.get("resolved_date") or ""):
            row["resolved_date"] = today.isoformat()
    else:
        row["resolved_date"] = ""
    return row

@app.post("/incidents/{incident_id}/transition")
def transition(incident_id: str, body: TransitionIn):
    row = get_row(incident_id)
    if row is None:
        raise HTTPException(404, "incident not found")
    row = apply_transition(row, body.status, body.today)
    upsert({k: row[k] for k in row})
    return {"id": incident_id, "status": row["status"], "resolved_date": row["resolved_date"]}

@app.patch("/incidents/{incident_id}")
def patch_incident(incident_id: str, body: IncidentPatch):
    row = get_row(incident_id)
    if row is None:
        raise HTTPException(404, "incident not found")
    patch = body.model_dump(exclude_unset=True)
    if "date" in patch and parse_day(patch["date"] or "") is None:
        raise HTTPException(422, "valid incident date required (impossible dates are rejected)")
    if patch.get("resolved_date") and parse_day(patch["resolved_date"]) is None:
        raise HTTPException(422, "resolved_date must be a real calendar date or empty")
    if "category" in patch: patch["category"] = norm_category(patch["category"])
    if "severity" in patch: patch["severity"] = norm_severity(patch["severity"])
    if "regression_test" in patch: patch["regression_test"] = norm_yesno(patch["regression_test"])
    if "action_items" in patch and patch["action_items"] is not None:
        patch["action_items"] = json.dumps(patch["action_items"])
    if "is_sample" in patch and patch["is_sample"] is not None:
        patch["is_sample"] = 1 if patch["is_sample"] else 0
    next_status = patch.pop("status", None)
    row.update({k: v for k, v in patch.items() if v is not None or k == "users_affected"})
    if next_status is not None and norm_status(next_status) != row["status"]:
        resolved_explicit = "resolved_date" in patch
        row = apply_transition(row, next_status)
        if resolved_explicit and row["status"] in ("fixed", "closed"):
            row["resolved_date"] = (patch.get("resolved_date") or "")[:10]
    cols = [k for k in row.keys()]
    upsert({k: row[k] for k in cols})
    return {"id": incident_id, "status": row["status"], "resolved_date": row["resolved_date"]}

@app.delete("/incidents/{incident_id}")
def delete_incident(incident_id: str):
    if get_row(incident_id) is None:
        raise HTTPException(404, "incident not found")
    with conn() as c:
        c.execute(f"DELETE FROM incidents WHERE id={ph()}", [incident_id])
    return {"deleted": incident_id}

def all_rows():
    with conn() as c:
        rows = c.execute("SELECT * FROM incidents ORDER BY date").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try: d["action_items"] = json.loads(d["action_items"] or "[]")
        except Exception: d["action_items"] = []
        d["is_sample"] = bool(d.get("is_sample"))
        d["source"] = d.get("source") or ""
        d["checked_at"] = d.get("checked_at") or ""
        out.append(d)
    return out

@app.get("/incidents")
def list_incidents(): return {"incidents": all_rows()}

@app.get("/export")
def export_backup():
    """JSON backup in the client's shape; re-imports 100% via /incidents/import.
    Labelled SAMPLE when sample rows are present; key-like strings stripped."""
    rows = all_rows()
    incidents = [{
        "id": r["id"], "date": r["date"], "model": r["model"],
        "promptSummary": redact(r["prompt_summary"]), "badOutput": redact(r["bad_output"]),
        "expectedOutput": redact(r["expected_output"]), "category": r["category"],
        "severity": r["severity"], "usersAffected": r["users_affected"],
        "detectedBy": r["detected_by"], "status": r["status"],
        "rootCause": redact(r["root_cause"]), "fix": redact(r["fix"]),
        "regressionTest": r["regression_test"], "resolvedDate": r["resolved_date"] or "",
        "actionItems": r["action_items"], "link": r["link"] or "",
        "source": r["source"], "checkedAt": r["checked_at"], "isSample": r["is_sample"],
    } for r in rows]
    out = {"app": "OutputAutopsy", "version": APP_VERSION,
           "exportedAt": datetime.now(timezone.utc).isoformat(), "incidents": incidents}
    if any(r["is_sample"] for r in rows):
        out["sample"] = True
        out["note"] = "SAMPLE incidents included — illustrative data, not real cases."
    return out

def analyze(row, today, repeat_keys):
    warnings = []
    d = parse_day(row["date"])
    age = (today - d).days if d else None
    future = age is not None and age < 0
    if future: warnings.append("Future-dated incident — aging not computed.")
    open_critical = row["status"] in ("open","investigating") and row["severity"] in ("sev1","sev2")
    if row["status"] == "closed" and not (row["fix"] or "").strip():
        warnings.append("Closed without a recorded fix.")
    if row["status"] in ("fixed","closed") and row["regression_test"] == "no":
        warnings.append("Fixed/closed without a regression test.")
    if row["status"] in ("fixed","closed") and row["regression_test"] == "unknown":
        warnings.append("Regression test not recorded.")
    if row["category"] == "unknown": warnings.append("Category unknown — not guessed.")
    if row["severity"] == "unknown": warnings.append("Severity unknown — not guessed.")
    resolved = parse_day(row.get("resolved_date") or "")
    if row.get("resolved_date") and resolved is None:
        warnings.append("Resolved date is not a real calendar date — excluded from MTTR.")
    if resolved and resolved > today:
        warnings.append("Resolved date is in the future — flagged and excluded from MTTR.")
    if d and resolved and resolved < d:
        warnings.append("Resolved date is before the incident date — excluded from MTTR.")
    overdue = [a for a in row["action_items"]
               if not a.get("done") and parse_day(a.get("due","")) and parse_day(a["due"]) < today]
    for a in overdue: warnings.append(f"Overdue action item: {a.get('text','')} due {a.get('due','')}.")
    repeat = f"{row['category']}|{row['model'].strip().lower()}" in repeat_keys
    if repeat: warnings.append("Repeat incident — same category and model seen before.")
    return {"age_days": None if (future or age is None) else age, "future_dated": future,
            "open_critical": open_critical, "repeat": repeat,
            "warnings": warnings, "overdue_actions": overdue}

@app.get("/summary")
def summary(now: str = ""):
    today = parse_day(now) or date.today()
    rows = all_rows()
    groups = {}
    for r in rows:
        if r["category"] == "unknown" or r["model"].strip().lower() in ("", "unknown"): continue
        groups.setdefault(f"{r['category']}|{r['model'].strip().lower()}", []).append(r)
    repeats = [{"category": v[0]["category"], "model": v[0]["model"], "count": len(v),
                "ids": [x["id"] for x in v]} for v in groups.values() if len(v) >= 2]
    repeat_keys = {f"{r['category']}|{r['model'].strip().lower()}" for r in repeats}
    analyses = {r["id"]: analyze(r, today, repeat_keys) for r in rows}
    durations = []
    for r in rows:
        if r["status"] in ("fixed","closed"):
            a, b = parse_day(r["date"]), parse_day(r["resolved_date"] or "")
            # Future resolved dates are flagged and excluded from MTTR.
            if a and b and a <= b <= today: durations.append((b - a).days)
    weeks = {}
    for r in rows:
        d = parse_day(r["date"])
        if not d or d > today: continue
        monday = d - timedelta(days=d.weekday())
        w = weeks.setdefault(monday.isoformat(), {"weighted": 0, "incidents": 0})
        w["weighted"] += SEV_WEIGHT.get(r["severity"], 0); w["incidents"] += 1
    return {
        "total": len(rows), "llm_calls": 0, "version": APP_VERSION,
        "sample_count": sum(1 for r in rows if r["is_sample"]),
        "sources": sorted({r["source"] for r in rows if r["source"]}),
        "by_category": dict(Counter(r["category"] for r in rows)),
        "by_model": dict(Counter(r["model"] for r in rows)),
        "by_severity": dict(Counter(r["severity"] for r in rows)),
        "by_status": dict(Counter(r["status"] for r in rows)),
        "repeats": repeats,
        "open_critical": [{"id": r["id"], "model": r["model"], "severity": r["severity"],
                           "age_days": analyses[r["id"]]["age_days"]}
                          for r in rows if analyses[r["id"]]["open_critical"]],
        "mttr_days": (sum(durations)/len(durations)) if durations else None,
        "mttr_count": len(durations),
        "overdue_action_count": sum(len(a["overdue_actions"]) for a in analyses.values()),
        "warning_count": sum(len(a["warnings"]) for a in analyses.values()),
        "trend": [{"week_start": k, **v} for k, v in sorted(weeks.items())],
        "analyses": analyses,
    }
