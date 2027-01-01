"""HandoffDesk API — mirrors completeness + draft logic (v0.2.0).
No API-key handling server-side; extra fields and invalid
severity/status/kind values are rejected (422). Unknown stays unknown."""
from datetime import datetime, timezone
from typing import Literal
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict
from .db import insert_analysis

app = FastAPI(title="HandoffDesk API", version="0.2.0")
H = 3600.0
D = 24 * H

class Item(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    kind: Literal["incident", "alert", "watch", "silence", "change", "followup"] = "incident"
    title: str
    severity: Literal["sev1", "sev2", "sev3", "sev4", "unknown"] = "unknown"
    status: Literal["open", "acknowledged", "monitoring", "resolved", "unknown"] = "unknown"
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
    impact: str = ""
    mitigation: str = ""
    escalation: str = ""
    runbook: str = ""
    nextUpdateAt: str | None = None
    scheduledAt: str | None = None
    snoozedUntil: str | None = None
    resolvedAt: str | None = None
    carriedCount: int = 0
    firstCarriedAt: str | None = None

class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[Item]
    now: str | None = None
    since: str | None = None

def _ts(v):
    if not v:
        return None
    try:
        dt = datetime.fromisoformat(v.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except ValueError:
        return None

def completeness(items, now):
    flags = []
    for i in items:
        if i.sample or i.status == "resolved":
            continue
        hot = i.severity in ("sev1", "sev2")
        low = i.severity in ("sev3", "sev4")
        if hot and not i.nextAction:
            flags.append({"itemId": i.id, "level": "critical", "reason": f"{i.severity.upper()} open with no next action"})
        if hot and not i.owner:
            flags.append({"itemId": i.id, "level": "critical", "reason": f"{i.severity.upper()} open with no owner"})
        if low and not i.nextAction:
            flags.append({"itemId": i.id, "level": "warning", "reason": f"{i.severity.upper()} open with no next action"})
        if low and not i.owner:
            flags.append({"itemId": i.id, "level": "warning", "reason": f"{i.severity.upper()} open with no owner"})
        if hot and i.kind in ("incident", "alert"):
            if not i.impact:
                flags.append({"itemId": i.id, "level": "warning", "reason": f"{i.severity.upper()} with no customer impact recorded"})
            if not i.mitigation:
                flags.append({"itemId": i.id, "level": "warning", "reason": f"{i.severity.upper()} with no mitigation/workaround recorded"})
            if not i.escalation:
                flags.append({"itemId": i.id, "level": "warning", "reason": f"{i.severity.upper()} with no escalation path"})
            if not i.runbook:
                flags.append({"itemId": i.id, "level": "info", "reason": f"{i.severity.upper()} with no runbook linked"})
            nu = _ts(i.nextUpdateAt)
            if nu is None:
                flags.append({"itemId": i.id, "level": "warning", "reason": f"{i.severity.upper()} with no next-update time promised"})
            elif nu < now:
                flags.append({"itemId": i.id, "level": "critical", "reason": "Promised next update is overdue"})
        if i.severity == "unknown":
            flags.append({"itemId": i.id, "level": "warning", "reason": "Severity unknown — cannot rank for handoff (urgency is not severity)"})
        if i.status == "unknown":
            flags.append({"itemId": i.id, "level": "warning", "reason": "Status unknown — confirm before handoff"})
        st = _ts(i.startedAt)
        if st is not None and now - st > 7 * D:
            flags.append({"itemId": i.id, "level": "warning", "reason": "Stale: open more than 7 days"})
        if st is not None and st > now and i.kind != "change":
            flags.append({"itemId": i.id, "level": "warning", "reason": "Start time is in the future — check clock/timezone"})
        if i.carriedCount >= 2:
            flags.append({"itemId": i.id, "level": "warning", "reason": f"Carried across {i.carriedCount} handoffs without closing"})
        if i.kind == "silence" or i.snoozedUntil:
            label = "Silence" if i.kind == "silence" else "Snooze"
            ex = _ts(i.expiresAt if i.kind == "silence" else i.snoozedUntil)
            if ex is None:
                flags.append({"itemId": i.id, "level": "warning", "reason": f"{label} with unknown expiry — unknown, not \"still muted\""})
            elif ex - now < 0:
                flags.append({"itemId": i.id, "level": "critical", "reason": f"{label} already expired — alerts are live again"})
            elif ex - now < 24 * H:
                flags.append({"itemId": i.id, "level": "warning", "reason": f"{label} expires within 24h"})
        if i.kind == "followup" and not i.dueAt:
            flags.append({"itemId": i.id, "level": "info", "reason": "Follow-up with unknown due date — not counted as due"})
        due = _ts(i.dueAt)
        if due is not None and due - now < 0:
            flags.append({"itemId": i.id, "level": "critical", "reason": "Follow-up overdue"})
        elif due is not None and due - now < 24 * H:
            flags.append({"itemId": i.id, "level": "info", "reason": "Follow-up due within 24h"})
        sched = _ts(i.scheduledAt)
        if i.kind == "change" and sched is not None and 0 <= sched - now < 24 * H:
            flags.append({"itemId": i.id, "level": "info", "reason": "Scheduled change in handoff window"})
            if not i.owner:
                flags.append({"itemId": i.id, "level": "warning", "reason": "Scheduled change in window with no owner"})
    rank = {"critical": 0, "warning": 1, "info": 2}
    return sorted(flags, key=lambda f: rank[f["level"]])

def draft(items, now, since=None):
    real = [i for i in items if not i.sample]
    open_items = [i for i in real if i.status != "resolved"]
    sev = {"sev1": 0, "sev2": 1, "unknown": 2, "sev3": 3, "sev4": 4}
    ids = lambda arr: [i.id for i in arr]
    silence_until = lambda i: _ts(i.expiresAt if i.kind == "silence" else i.snoozedUntil)
    silences = [i for i in open_items if i.kind == "silence" or i.snoozedUntil]
    since_ts = since if since is not None else now - 24 * H
    return {
        "unresolved": ids(sorted([i for i in open_items if i.kind in ("incident", "alert")], key=lambda i: sev.get(i.severity, 2))),
        "expiringSilences": ids([i for i in silences if silence_until(i) is not None and 0 <= silence_until(i) - now < 24 * H]),
        "expiredSilences": ids([i for i in silences if silence_until(i) is not None and silence_until(i) < now]),
        "unknownExpirySilences": ids([i for i in silences if silence_until(i) is None]),
        # unknown due date is NOT listed as due
        "followUpsDue": ids([i for i in open_items if i.kind == "followup" and _ts(i.dueAt) is not None and _ts(i.dueAt) - now < 24 * H]),
        "followUpsUnknownDue": ids([i for i in open_items if i.kind == "followup" and not i.dueAt]),
        "scheduledChanges": ids([i for i in open_items if i.kind == "change" and _ts(i.scheduledAt) is not None and 0 <= _ts(i.scheduledAt) - now < 24 * H]),
        "riskyChanges": ids([i for i in open_items if i.kind == "change" and (i.severity in ("sev1", "sev2", "unknown") or (_ts(i.startedAt) is not None and _ts(i.startedAt) <= now and now - _ts(i.startedAt) < 48 * H))]),
        "watch": ids([i for i in open_items if i.kind == "watch"]),
        "resolvedDuringShift": ids([i for i in real if i.status == "resolved" and ((_ts(i.resolvedAt) is not None and _ts(i.resolvedAt) >= since_ts) or (_ts(i.resolvedAt) is None and _ts(i.updatedAt) is not None and _ts(i.updatedAt) >= since_ts))]),
    }

@app.get("/health")
def health():
    return {"ok": True, "app": "HandoffDesk", "version": "0.2.0", "llm_calls": 0}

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
        "carried": len([i for i in open_items if i.carriedCount > 0]),
        "flags": len(flags), "criticalFlags": len([f for f in flags if f["level"] == "critical"]),
    }
    try:
        insert_analysis(len(open_items), metrics["criticalFlags"] if metrics else 0, len(flags))
    except Exception:
        pass
    return {"flags": flags, "draft": draft(body.items, now, _ts(body.since)), "metrics": metrics}
