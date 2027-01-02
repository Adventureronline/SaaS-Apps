"""OwnerAtlas API v0.1.0 — mirrors ownership-coverage scoring. Zero AI calls.
Secret-named fields and secret-shaped values are rejected (422); no key handling.
Unknown tier/lifecycle never reads as covered; deprecated excluded; an owner
who left is not effective ownership."""
import math
import re
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db

app = FastAPI(title="OwnerAtlas API", version="0.1.0")

SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|sdk[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,})", re.I)


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "validation error"})


@app.on_event("startup")
def startup():
    db.init()


class ServiceIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=300)
    ownerTeam: str = ""
    ownerPerson: str = ""
    ownerStatus: Literal["active", "left", "unknown"] = "unknown"
    oncall: str = ""
    tier: Literal["critical", "high", "medium", "low", "unknown"] = "unknown"
    lifecycle: Literal["active", "deprecated", "experimental", "unknown"] = "unknown"
    repo: str = ""
    runbook: str = ""
    dashboard: str = ""
    dependencies: list[str] = Field(default_factory=list, max_length=500)
    lastReviewedAt: Optional[str] = None
    sample: bool = False

    @field_validator("name", "ownerTeam", "ownerPerson", "oncall")
    @classmethod
    def no_secrets(cls, v: str) -> str:
        if SECRET_VALUE.search(v or ""):
            raise ValueError("secret-shaped value refused")
        return v

    @field_validator("repo", "runbook", "dashboard")
    @classmethod
    def safe_links(cls, v: str) -> str:
        if v and not re.match(r"^https?://[^/@\s]+(/|$)", v):
            raise ValueError("link must be http/https without credentials")
        return v


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    services: list[ServiceIn] = Field(max_length=5000)
    now: Optional[str] = None


def parse_dt(v):
    if not v:
        return None
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def assess(s: ServiceIn, now: datetime) -> dict:
    reviewed = parse_dt(s.lastReviewedAt)
    review_age = math.floor((now - reviewed).total_seconds() / 86400) if reviewed else None
    owner = "" if s.ownerStatus == "left" else (s.ownerTeam.strip() or s.ownerPerson.strip())
    out = {"name": s.name, "reviewAgeDays": review_age, "effectiveOwner": owner,
           "deductions": [], "reasons": []}
    if s.lifecycle == "deprecated":
        return {**out, "category": "deprecated", "score": None,
                "reasons": ["Deprecated — excluded from ownership coverage; missing owner is not an orphan finding"]}
    d, reasons = [], []
    if s.ownerStatus == "left" and (s.ownerPerson.strip() or s.ownerTeam.strip()):
        d.append({"label": f"Named owner ({s.ownerPerson or s.ownerTeam}) has left — not effective ownership", "points": 35})
    elif not owner:
        d.append({"label": "No owner team or person", "points": 35})
    if s.ownerStatus == "unknown" and owner:
        reasons.append("Owner employment status unknown — verify they are still here")
    if not s.oncall.strip():
        d.append({"label": "No on-call rotation / contact", "points": 25})
    if s.tier == "unknown":
        d.append({"label": "Tier/criticality unknown — never assumed low", "points": 15})
    if s.lifecycle == "unknown":
        d.append({"label": "Lifecycle unknown (active/deprecated not stated)", "points": 10})
    if s.lifecycle == "experimental":
        reasons.append("Experimental lifecycle — ownership still required")
    if not s.runbook:
        d.append({"label": "No runbook link", "points": 15 if s.tier in ("critical", "high") else 10})
    if not s.repo:
        d.append({"label": "No repo link", "points": 5})
    if not s.dashboard:
        d.append({"label": "No dashboard link", "points": 5})
    if review_age is None:
        d.append({"label": "Ownership review date unknown", "points": 10})
    elif review_age < -1:
        reasons.append("Review date is in the future (clock skew?) — verify")
    elif review_age > 180:
        d.append({"label": f"Ownership review stale ({review_age}d > 180d)", "points": 15})
    elif review_age > 90:
        d.append({"label": f"Ownership review ageing ({review_age}d > 90d)", "points": 10})
    score = max(0, min(100, 100 - sum(x["points"] for x in d)))
    if not owner:
        category = "orphan"
    elif s.tier == "unknown" or s.lifecycle == "unknown" or (review_age is not None and review_age < -1):
        category = "unknown"
    elif not s.oncall.strip() or d:
        category = "at-risk"
    else:
        category = "covered"
    if category == "orphan":
        reasons.append("Orphan — nobody effectively owns this service")
    if category == "covered":
        reasons.append("Owner, on-call, tier, lifecycle and fresh review all present")
    return {**out, "category": category,
            "score": None if category == "unknown" else score,
            "deductions": d, "reasons": reasons}


@app.get("/health")
def health():
    return {"ok": True, "app": "owneratlas", "version": "0.1.0"}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    now = parse_dt(payload.now) or datetime.now(timezone.utc)
    real = [s for s in payload.services if not s.sample]
    results = [assess(s, now) for s in real]
    counts = {c: sum(1 for r in results if r["category"] == c)
              for c in ["orphan", "at-risk", "covered", "unknown", "deprecated"]}
    eligible = len(real) - counts["deprecated"]
    coverage = round(counts["covered"] / eligible * 100) if eligible > 0 else None
    by_person = {}
    for s in real:
        if s.lifecycle == "deprecated" or s.ownerStatus == "left":
            continue
        if s.tier in ("critical", "high") and s.ownerPerson.strip():
            by_person.setdefault(s.ownerPerson.strip(), []).append(s.name)
    spok = [{"person": p, "services": v} for p, v in by_person.items() if len(v) >= 3]
    try:
        db.log_analysis(len(real), counts["orphan"], counts["at-risk"])
    except Exception:
        pass
    return {"total": len(real), "counts": counts, "eligible": eligible,
            "coverage": coverage, "singlePointOfKnowledge": spok, "results": results}
