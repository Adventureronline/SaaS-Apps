"""ContractorWatch API v0.1.0 — mirrors contractor access expiry findings.
Zero AI calls. Secret-named fields and secret-shaped values rejected (422)."""
import math
import re
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db

app = FastAPI(title="ContractorWatch API", version="0.1.0")

SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|access[_-]?token\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})", re.I)


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "validation error"})


@app.on_event("startup")
def startup():
    db.init()


class GrantIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    person: str = Field(min_length=1, max_length=300)
    company: str = ""
    sponsor: str = ""
    systems: list[str] = Field(default_factory=list, max_length=100)
    accessLevel: Literal["read", "write", "admin", "unknown"] = "unknown"
    startAt: Optional[str] = None
    endAt: Optional[str] = None
    endState: Literal["dated", "none", "unknown"] = "unknown"
    lastUsedAt: Optional[str] = None
    status: Literal["active", "revoked", "expired", "pending", "unknown"] = "unknown"
    sample: bool = False

    @field_validator("person", "company", "sponsor")
    @classmethod
    def no_secrets(cls, v: str) -> str:
        if SECRET_VALUE.search(v or ""):
            raise ValueError("secret-shaped value refused")
        return v

    @field_validator("systems")
    @classmethod
    def no_secret_systems(cls, v: list[str]) -> list[str]:
        if any(SECRET_VALUE.search(x or "") for x in v):
            raise ValueError("secret-shaped value refused")
        return v


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    grants: list[GrantIn] = Field(max_length=5000)
    now: Optional[str] = None


def parse_dt(v):
    if not v:
        return None
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def calendar_days_to(d: datetime, now: datetime) -> int:
    return (d.date() - now.date()).days


def assess(g: GrantIn, now: datetime) -> dict:
    end = parse_dt(g.endAt) if g.endState == "dated" else None
    days_to_expiry = calendar_days_to(end, now) if end else None
    used = parse_dt(g.lastUsedAt)
    dormant = -calendar_days_to(used, now) if used else None
    out = {"person": g.person, "daysToExpiry": days_to_expiry, "dormantDays": dormant, "findings": []}
    if g.status in ("revoked", "expired"):
        label = ("Revoked — closed, never alerts" if g.status == "revoked"
                 else "Expired & deprovisioned — closed, never alerts")
        return {**out, "category": "closed",
                "findings": [{"code": "closed", "severity": "info", "label": label}]}
    if g.status == "pending":
        findings = [{"code": "pending", "severity": "info", "label": "Pending approval — not yet active"}]
        if days_to_expiry is not None and days_to_expiry < 0:
            findings.append({"code": "pending-past-end", "severity": "medium",
                             "label": f"Pending but end date passed {-days_to_expiry}d ago — approve with a new end date or reject"})
        if not g.sponsor.strip():
            findings.append({"code": "sponsorless", "severity": "medium", "label": "No internal sponsor named"})
        return {**out, "category": "pending", "findings": findings}

    f = []
    if g.status == "unknown":
        f.append({"code": "unknown-status", "severity": "high",
                  "label": "Status unknown — never assume access is safely off or on"})
    if g.endState == "dated" and days_to_expiry is not None:
        if days_to_expiry < 0:
            admin = " with ADMIN access" if g.accessLevel == "admin" else ""
            f.append({"code": "expired-active", "severity": "critical",
                      "label": f"EXPIRED {-days_to_expiry}d ago but still active{admin} — deprovision or re-approve now"})
        elif days_to_expiry <= 7:
            f.append({"code": "expiring-7", "severity": "high",
                      "label": f"Expires in {days_to_expiry}d (≤7d) — extend with re-approval or plan deprovision"})
        elif days_to_expiry <= 30:
            f.append({"code": "expiring-30", "severity": "medium",
                      "label": f"Expires in {days_to_expiry}d (≤30d)"})
    elif g.endState == "none":
        admin = " with ADMIN access" if g.accessLevel == "admin" else ""
        f.append({"code": "no-expiry", "severity": "high",
                  "label": f"No expiry date on this grant{admin} — set an end date"})
    else:
        f.append({"code": "unknown-end", "severity": "high",
                  "label": "End date unknown — never safe, verify the contract end"})
    if not g.sponsor.strip():
        f.append({"code": "sponsorless",
                  "severity": "high" if g.accessLevel == "admin" else "medium",
                  "label": "No internal sponsor — nobody accountable for this access"})
    if dormant is None:
        f.append({"code": "unknown-last-used", "severity": "medium",
                  "label": "Last used unknown — dormancy cannot be judged"})
    elif dormant < -1:
        f.append({"code": "future-last-used", "severity": "medium",
                  "label": "Last used is future-dated (clock skew?) — verify"})
    elif dormant >= 30:
        f.append({"code": "dormant", "severity": "medium",
                  "label": f"Dormant — not used for {dormant}d (≥30d)"})
    start = parse_dt(g.startAt)
    if start and calendar_days_to(start, now) > 0:
        f.append({"code": "not-started", "severity": "medium",
                  "label": "Active before its start date — verify"})
    if not g.startAt:
        f.append({"code": "unknown-start", "severity": "info", "label": "Start date unknown"})
    if not g.company.strip():
        f.append({"code": "unknown-company", "severity": "info", "label": "Company/vendor unknown"})
    if g.accessLevel == "unknown":
        f.append({"code": "unknown-level", "severity": "info", "label": "Access level unknown"})

    if any(x["severity"] == "critical" for x in f):
        category = "critical"
    elif any(x["code"] in ("expiring-7", "expiring-30") for x in f):
        category = "expiring"
    elif any(x["severity"] in ("high", "medium") for x in f):
        category = "attention"
    else:
        category = "ok"
    return {**out, "category": category, "findings": f}


@app.get("/health")
def health():
    return {"ok": True, "app": "contractorwatch", "version": "0.1.0"}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    now = parse_dt(payload.now) or datetime.now(timezone.utc)
    real = [g for g in payload.grants if not g.sample]
    results = [assess(g, now) for g in real]
    counts = {c: sum(1 for r in results if r["category"] == c)
              for c in ["critical", "expiring", "attention", "ok", "pending", "closed"]}
    try:
        db.log_analysis(len(real), counts["critical"], counts["expiring"])
    except Exception:
        pass
    return {"total": len(real), "counts": counts, "results": results}
