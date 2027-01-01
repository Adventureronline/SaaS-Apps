"""OutputAutopsy API — mirrors the app's summary/repeat/aging logic.

Zero LLM calls. No API-key handling server-side: the optional AI draft is
bring-your-own-key in the client only, and key fields are rejected here.
"""
import json, uuid
from collections import Counter
from datetime import date, timedelta
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from .db import conn, init, ph

app = FastAPI(title="OutputAutopsy API", version="0.1.0")

CATEGORIES = {"hallucination","pii-leak","toxic","wrong-action","format","cost-runaway"}
SEVERITIES = {"sev1","sev2","sev3","sev4"}
STATUSES = {"open","investigating","fixed","closed"}
SEV_WEIGHT = {"sev1":8,"sev2":4,"sev3":2,"sev4":1,"unknown":0}

class ActionItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str
    due: str = ""
    done: bool = False

class IncidentIn(BaseModel):
    # extra="forbid" => an api_key/key field in the payload is rejected, never stored.
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    date: str
    model: str = "unknown"
    prompt_summary: str = ""
    bad_output: str = ""
    expected_output: str = ""
    category: str = "unknown"
    severity: str = "unknown"
    users_affected: int | None = None
    detected_by: str = ""
    status: str = "unknown"
    root_cause: str = ""
    fix: str = ""
    regression_test: str = "unknown"
    resolved_date: str = ""
    action_items: list[ActionItem] = Field(default_factory=list)
    link: str = ""

def norm_category(v): return v if v in CATEGORIES else "unknown"
def norm_severity(v): return v if v in SEVERITIES else "unknown"
def norm_status(v): return v if v in STATUSES else "unknown"
def norm_yesno(v): return v if v in ("yes","no") else "unknown"

def parse_day(s):
    try: return date.fromisoformat(str(s)[:10])
    except Exception: return None

@app.on_event("startup")
def startup(): init()

@app.get("/health")
def health(): return {"ok": True, "app": "OutputAutopsy", "llm_calls": 0}

@app.post("/incidents")
def create_incident(body: IncidentIn):
    if parse_day(body.date) is None:
        raise HTTPException(422, "valid incident date required")
    row = {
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
        "link": body.link,
    }
    cols = list(row.keys()); p = ph()
    with conn() as c:
        c.execute(f"INSERT INTO incidents({','.join(cols)}) VALUES({','.join([p]*len(cols))})",
                  [row[k] for k in cols])
    return {"stored": row["id"], "category": row["category"], "severity": row["severity"]}

def all_rows():
    with conn() as c:
        rows = c.execute("SELECT * FROM incidents ORDER BY date").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try: d["action_items"] = json.loads(d["action_items"] or "[]")
        except Exception: d["action_items"] = []
        out.append(d)
    return out

@app.get("/incidents")
def list_incidents(): return {"incidents": all_rows()}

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
            a, b = parse_day(r["date"]), parse_day(r["resolved_date"])
            if a and b and b >= a: durations.append((b - a).days)
    weeks = {}
    for r in rows:
        d = parse_day(r["date"])
        if not d or d > today: continue
        monday = d - timedelta(days=d.weekday())
        w = weeks.setdefault(monday.isoformat(), {"weighted": 0, "incidents": 0})
        w["weighted"] += SEV_WEIGHT.get(r["severity"], 0); w["incidents"] += 1
    return {
        "total": len(rows), "llm_calls": 0,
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
