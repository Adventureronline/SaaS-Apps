"""ReadinessDeck API v0.1.0 — mirrors go/no-go verdict. Zero AI calls.
Secret-named fields and secret-shaped values are rejected (422); no key handling."""
import re
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional
from urllib.parse import urlparse

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db

app = FastAPI(title="ReadinessDeck API", version="0.1.0")

SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,})", re.I)


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "validation error"})


@app.on_event("startup")
def startup():
    db.init()


class ItemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=300)
    critical: bool = False
    status: Literal["pass", "fail", "waived", "unknown"] = "unknown"
    owner: str = ""
    evidenceUrl: str = ""
    evidenceAt: Optional[str] = None
    evidenceExpiresAt: Optional[str] = None
    waiverReason: str = ""
    waiverApprover: str = ""

    @field_validator("title", "owner", "waiverReason", "waiverApprover")
    @classmethod
    def no_secrets(cls, v: str) -> str:
        if SECRET_VALUE.search(v or ""):
            raise ValueError("secret-shaped value refused")
        return v

    @field_validator("evidenceUrl")
    @classmethod
    def safe_url(cls, v: str) -> str:
        if not v:
            return v
        u = urlparse(v)
        if u.scheme not in ("http", "https") or u.username or u.password:
            raise ValueError("evidence link must be http/https without credentials")
        return v


class ReleaseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=300)
    version: str = ""
    sample: bool = False
    items: list[ItemIn] = Field(default_factory=list, max_length=1000)


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    releases: list[ReleaseIn] = Field(max_length=500)
    now: Optional[str] = None


def parse_dt(v):
    if not v:
        return None
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def assess(r: ReleaseIn, now: datetime) -> dict:
    total = len(r.items)
    if not total:
        return {"name": r.name, "version": r.version, "verdict": "INSUFFICIENT EVIDENCE",
                "readiness": None, "ready": 0, "total": 0,
                "blockers": ["No checklist items — readiness unknown, never GO"], "warnings": []}
    blockers, warnings = [], []
    ready, any_fail, any_unknown = 0, False, False
    for it in r.items:
        crit = " (critical)" if it.critical else ""
        if it.status == "fail":
            any_fail = True; blockers.append(f"{it.title}: FAILED{crit}")
        elif it.status == "waived":
            if not it.waiverReason.strip() or not it.waiverApprover.strip():
                any_unknown = True
                missing = "reason" if not it.waiverReason.strip() else "approver"
                blockers.append(f"{it.title}: waived without {missing} — waiver invalid, not ready{crit}")
            else:
                ready += 1
                warnings.append(f"{it.title}: waived by {it.waiverApprover} — {it.waiverReason}")
        elif it.status == "pass":
            exp, at = parse_dt(it.evidenceExpiresAt), parse_dt(it.evidenceAt)
            if exp and exp < now:
                any_unknown = True
                blockers.append(f"{it.title}: evidence expired {str(it.evidenceExpiresAt)[:10]} — pass no longer counts{crit}")
            elif at and at > now + timedelta(days=1):
                any_unknown = True
                blockers.append(f"{it.title}: evidence dated in the future — verify{crit}")
            else:
                ready += 1
                if it.critical and not it.evidenceUrl:
                    warnings.append(f"{it.title}: critical pass without evidence link")
        else:
            any_unknown = True
            blockers.append(f"{it.title}: unknown — never counts as ready{crit}")
    verdict = "NO-GO" if any_fail else "INSUFFICIENT EVIDENCE" if any_unknown else "GO"
    return {"name": r.name, "version": r.version, "verdict": verdict,
            "readiness": round(ready / total * 100), "ready": ready, "total": total,
            "blockers": blockers, "warnings": warnings}


@app.get("/health")
def health():
    return {"ok": True, "app": "readinessdeck", "version": "0.1.0"}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    now = parse_dt(payload.now) or datetime.now(timezone.utc)
    real = [r for r in payload.releases if not r.sample]
    results = [assess(r, now) for r in real]
    counts = {v: sum(1 for x in results if x["verdict"] == v)
              for v in ["GO", "NO-GO", "INSUFFICIENT EVIDENCE"]}
    try:
        db.log_analysis(len(real), counts["GO"], counts["NO-GO"])
    except Exception:
        pass
    return {"total": len(real), "counts": counts, "results": results}
