"""SLAWatch API — mirrors the app's SLA evaluation. Counts-only logging, no secrets."""
import re
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import db

app = FastAPI(title="SLAWatch API", version="0.1.0")

SECRET_NAME = re.compile(r"(secret|token|password|passwd|api[_-]?key|private[_-]?key|credential|auth)", re.I)
SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})")


@app.exception_handler(RequestValidationError)
async def validation_handler(_: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "validation error"})


@app.on_event("startup")
def startup():
    try:
        db.init()
    except Exception:
        pass  # analysis still works without the log store


class Ticket(BaseModel):
    key: str = Field(max_length=200)
    title: str = Field(default="", max_length=500)
    priority: Literal["P1", "P2", "P3", "P4", "unknown"] = "unknown"
    status: Literal["open", "in-progress", "paused", "resolved", "closed", "cancelled", "unknown"] = "unknown"
    team: str = Field(default="", max_length=200)
    created_at: Optional[datetime] = None
    first_response_at: Optional[datetime] = None
    resolved_at: Optional[datetime] = None
    paused_minutes: float = Field(default=0, ge=0)
    pause_started_at: Optional[datetime] = None
    sample: bool = False

    model_config = {"extra": "forbid"}


class Policy(BaseModel):
    priority: Literal["P1", "P2", "P3", "P4"]
    response_hours: float = Field(gt=0)
    resolution_hours: float = Field(gt=0)
    model_config = {"extra": "forbid"}


class AnalyzeRequest(BaseModel):
    tickets: list[Ticket] = Field(max_length=5000)
    policies: list[Policy] = [
        Policy(priority="P1", response_hours=1, resolution_hours=8),
        Policy(priority="P2", response_hours=4, resolution_hours=24),
        Policy(priority="P3", response_hours=8, resolution_hours=40),
        Policy(priority="P4", response_hours=24, resolution_hours=80),
    ]
    now: Optional[datetime] = None
    model_config = {"extra": "forbid"}


def business_minutes(a: datetime, b: datetime, workdays=(0, 1, 2, 3, 4), start=9, end=17) -> float:
    if b <= a:
        return 0.0
    mins, cur = 0.0, a.replace(hour=0, minute=0, second=0, microsecond=0)
    while cur <= b:
        if cur.weekday() in workdays:
            s, e = cur.replace(hour=start), cur.replace(hour=end)
            lo, hi = max(a, s), min(b, e)
            if hi > lo:
                mins += (hi - lo).total_seconds() / 60
        cur += timedelta(days=1)
    return round(mins)


def clock(created, end, target_h, paused_min, done):
    if created is None or target_h is None:
        return "unknown"
    if end is None:
        return "unknown"  # missing timestamp never met
    elapsed = max(0.0, business_minutes(created, end) - max(0.0, paused_min))
    if elapsed > target_h * 60:
        return "breach"
    if not done and elapsed >= target_h * 60 * 0.75:
        return "at-risk"
    return "met"


def evaluate(t: Ticket, policies: dict, now: datetime) -> str:
    if t.status == "cancelled":
        return "excluded"
    pol = policies.get(t.priority)
    created = t.created_at if (t.created_at and t.created_at <= now) else None
    freeze = t.pause_started_at if (t.status == "paused" and t.pause_started_at) else now
    done = t.status in ("resolved", "closed")
    resp_end = t.first_response_at or (None if done else freeze)
    res_end = t.resolved_at if done else freeze
    resp = clock(created, resp_end, pol.response_hours if pol else None, 0, bool(t.first_response_at))
    res = clock(created, res_end, pol.resolution_hours if pol else None, t.paused_minutes, done)
    rank = {"breach": 4, "unknown": 3, "at-risk": 2, "met": 1, "excluded": 0}
    return resp if rank[resp] >= rank[res] else res


@app.get("/health")
def health():
    return {"ok": True, "app": "slawatch", "version": "0.1.0"}


@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    for t in req.tickets:
        for v in (t.key, t.title, t.team):
            if SECRET_VALUE.search(v or ""):
                raise HTTPException(422, "secret-shaped value refused")
    now = req.now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    policies = {p.priority: p for p in req.policies}
    real = [t for t in req.tickets if not t.sample]
    results = [{"key": t.key, "overall": evaluate(t, policies, now)} for t in real]
    finals = [t for t, r in zip(real, results)
              if t.status in ("resolved", "closed") and r["overall"] != "unknown"]
    met = sum(1 for t, r in zip(real, results)
              if t.status in ("resolved", "closed") and r["overall"] == "met")
    counts = {s: sum(1 for r in results if r["overall"] == s)
              for s in ("breach", "at-risk", "met", "unknown", "excluded")}
    try:
        db.log_analysis(len(real), counts["breach"], counts["unknown"])
    except Exception:
        pass
    return {
        "total": len(real), **counts,
        "attainment_pct": round(1000 * met / len(finals)) / 10 if finals else None,
        "attainment_denominator": len(finals),
        "results": results,
    }
