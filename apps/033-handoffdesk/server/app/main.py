"""HandoffDesk API — mirrors completeness + draft logic (v0.1.0).
No API-key handling server-side; extra fields are rejected."""
from datetime import datetime, timezone
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict
from .db import conn, init

app = FastAPI(title="HandoffDesk API", version="0.1.0")
H = 3600.0
D = 24 * H

class Item(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    kind: str = "incident"
    title: str
    severity: str = "unknown"
    status: str = "unknown"
    startedAt: str | None = None
    owner: str = ""
    nextAction: str = ""
    dueAt: str | None = None
    expiresAt: str | None = None
    service: str = ""
    link: str = ""
    notes: str = ""
    sample: bool = False
    source: str = "api"
    updatedAt: str | None = None

class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[Item]
    now: str | None = None

def _ts(v):
    if not v:
        return None
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None

def completeness(items, now):
    flags = []
    for i in items:
        if i.sample or i.status == "resolved":
            continue
        hot = i.severity in ("sev1", "sev2")
        if hot and not i.nextAction:
            flags.append({"itemId": i.id, "level": "critical", "reason": f"{i.severity.upper()} open with no next action"})
        if hot and not i.owner:
            flags.append({"itemId": i.id, "level": "critical", "reason": f"{i.severity.upper()} open with no owner"})
        if i.severity == "unknown":
            flags.append({"itemId": i.id, "level": "warning", "reason": "Severity unknown"})
        if i.status == "unknown":
            flags.append({"itemId": i.id, "level": "warning", "reason": "Status unknown"})
        st = _ts(i.startedAt)
        if st is not None and now - st > 7 * D:
            flags.append({"itemId": i.id, "level": "warning", "reason": "Stale: open more than 7 days"})
        if st is not None and st > now:
            flags.append({"itemId": i.id, "level": "warning", "reason": "Start time is in the future"})
        if i.kind == "silence":
            ex = _ts(i.expiresAt)
            if ex is None:
                flags.append({"itemId": i.id, "level": "warning", "reason": "Silence with unknown expiry"})
            elif ex - now < 0:
                flags.append({"itemId": i.id, "level": "critical", "reason": "Silence already expired"})
            elif ex - now < 24 * H:
                flags.append({"itemId": i.id, "level": "warning", "reason": "Silence expires within 24h"})
        due = _ts(i.dueAt)
        if due is not None and due - now < 0:
            flags.append({"itemId": i.id, "level": "critical", "reason": "Follow-up overdue"})
        elif due is not None and due - now < 24 * H:
            flags.append({"itemId": i.id, "level": "info", "reason": "Follow-up due within 24h"})
    rank = {"critical": 0, "warning": 1, "info": 2}
    return sorted(flags, key=lambda f: rank[f["level"]])

def draft(items, now):
    real = [i for i in items if not i.sample and i.status != "resolved"]
    sev = {"sev1": 0, "sev2": 1, "unknown": 2, "sev3": 3, "sev4": 4}
    ids = lambda arr: [i.id for i in arr]
    return {
        "unresolved": ids(sorted([i for i in real if i.kind in ("incident", "alert")], key=lambda i: sev.get(i.severity, 2))),
        "expiringSilences": ids([i for i in real if i.kind == "silence" and (_ts(i.expiresAt) is None or _ts(i.expiresAt) - now < 24 * H)]),
        "followUpsDue": ids([i for i in real if i.kind == "followup" and (_ts(i.dueAt) is None or _ts(i.dueAt) - now < 24 * H)]),
        "riskyChanges": ids([i for i in real if i.kind == "change" and (i.severity in ("sev1", "sev2", "unknown") or (_ts(i.startedAt) is not None and now - _ts(i.startedAt) < 48 * H))]),
        "watch": ids([i for i in real if i.kind == "watch"]),
    }

@app.get("/health")
def health():
    return {"ok": True, "app": "HandoffDesk", "version": "0.1.0", "llm_calls": 0}

@app.post("/analyze")
def analyze(body: AnalyzeIn):
    now = _ts(body.now) or datetime.now(timezone.utc).timestamp()
    flags = completeness(body.items, now)
    real = [i for i in body.items if not i.sample]
    open_items = [i for i in real if i.status != "resolved"]
    metrics = None if not real else {
        "total": len(real), "open": len(open_items),
        "sev1Open": len([i for i in open_items if i.severity == "sev1"]),
        "unknownSeverity": len([i for i in open_items if i.severity == "unknown"]),
        "flags": len(flags), "criticalFlags": len([f for f in flags if f["level"] == "critical"]),
    }
    try:
        init()
        with conn() as c:
            c.execute("INSERT INTO analysis_log(open_items,critical_flags,total_flags) VALUES (?,?,?)",
                      (len(open_items), metrics["criticalFlags"] if metrics else 0, len(flags)))
            c.commit()
    except Exception:
        pass
    return {"flags": flags, "draft": draft(body.items, now), "metrics": metrics}
