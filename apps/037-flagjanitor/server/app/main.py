"""FlagJanitor API v0.1.0 — mirrors stale-flag scoring. Zero AI calls.
Secret-named fields and secret-shaped values are rejected (422); no key handling."""
import math
import re
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db

app = FastAPI(title="FlagJanitor API", version="0.1.0")

SECRET_FIELD = re.compile(r"(api[_-]?key|sdk[_-]?key|access[_-]?token|auth|secret|password|credential|private[_-]?key|bearer)", re.I)
SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|sdk[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,})", re.I)


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    # Never echo submitted values back (may contain secrets / NaN).
    return JSONResponse(status_code=422, content={"detail": "validation error"})


@app.on_event("startup")
def startup():
    db.init()


class FlagIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=1, max_length=300)
    name: str = ""
    kind: Literal["temporary", "permanent", "unknown"] = "unknown"
    createdAt: Optional[str] = None
    lastEvaluatedAt: Optional[str] = None
    expiryAt: Optional[str] = None
    owner: str = ""
    archived: bool = False
    sample: bool = False

    @field_validator("key", "name", "owner")
    @classmethod
    def no_secrets(cls, v: str) -> str:
        if SECRET_VALUE.search(v or ""):
            raise ValueError("secret-shaped value refused")
        return v


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    flags: list[FlagIn] = Field(max_length=5000)
    now: Optional[str] = None


def parse_dt(v):
    if not v:
        return None
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def assess(f: FlagIn, now: datetime) -> dict:
    created, evaluated = parse_dt(f.createdAt), parse_dt(f.lastEvaluatedAt)
    age = math.floor((now - created).total_seconds() / 86400) if created else None
    idle = math.floor((now - evaluated).total_seconds() / 86400) if evaluated else None
    out = {"key": f.key, "ageDays": age, "idleDays": idle, "deductions": [], "reasons": []}
    if f.archived:
        return {**out, "category": "archived", "score": None,
                "reasons": ["Archived — excluded from cleanup scoring"]}
    if f.kind == "permanent":
        return {**out, "category": "keep", "score": 0,
                "reasons": ["Permanent flag — excluded from stale cleanup, never stale"]}
    if f.kind == "unknown":
        return {**out, "category": "unknown", "score": None,
                "reasons": ["Kind unknown — never cleanup-ready"]}
    if created is None:
        return {**out, "category": "unknown", "score": None,
                "reasons": ["Created date unknown — age cannot be judged"]}
    if evaluated is None:
        return {**out, "category": "unknown", "score": None,
                "reasons": ["Last evaluated unknown — never safe to delete on missing data"]}
    if age < -1 or idle < -1:
        return {**out, "category": "unknown", "score": None,
                "reasons": ["Future-dated created/last-evaluated — verify before cleanup"]}
    d = []
    age, idle = max(0, age), max(0, idle)
    for limit, pts in [(365, 35), (180, 25), (90, 15), (30, 5)]:
        if age >= limit:
            d.append({"label": f"Age {age}d (≥{limit}d)", "points": pts}); break
    for limit, pts in [(180, 40), (90, 30), (30, 15), (7, 5)]:
        if idle >= limit:
            d.append({"label": f"Not evaluated for {idle}d (≥{limit}d)", "points": pts}); break
    if not f.owner.strip():
        d.append({"label": "Ownerless — nobody to confirm removal", "points": 15})
    expiry = parse_dt(f.expiryAt)
    if expiry and expiry < now:
        d.append({"label": "Expiry date passed", "points": 20})
    elif not f.expiryAt:
        d.append({"label": "No expiry date set", "points": 10})
    score = min(100, sum(x["points"] for x in d))
    category = "cleanup-ready" if score >= 70 else "review" if score >= 40 else "keep"
    reasons = []
    if category == "cleanup-ready" and idle < 90:
        category = "review"
        reasons.append(f"Evaluated {idle}d ago (<90d) — capped at review, not cleanup-ready")
    if category == "keep":
        reasons.append("Recent / low staleness — keep")
    return {**out, "category": category, "score": score, "deductions": d, "reasons": reasons}


@app.get("/health")
def health():
    return {"ok": True, "app": "flagjanitor", "version": "0.1.0"}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    now = parse_dt(payload.now) or datetime.now(timezone.utc)
    real = [f for f in payload.flags if not f.sample]
    results = [assess(f, now) for f in real]
    counts = {c: sum(1 for r in results if r["category"] == c)
              for c in ["cleanup-ready", "review", "keep", "unknown", "archived"]}
    try:
        db.log_analysis(len(real), counts["cleanup-ready"], counts["review"])
    except Exception:
        pass  # counts-only log must never break analysis
    return {"total": len(real), "counts": counts, "results": results}
