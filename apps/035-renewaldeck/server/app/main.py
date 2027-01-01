"""RenewalDeck API v0.1.0 — mirrors deadline/state/uplift/exposure logic.
Zero AI calls. Secret-named fields (extra=forbid) and secret-shaped values
are rejected with 422. Unknown is never safe/ok/zero."""
import math
import re
from datetime import date, timedelta
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db

app = FastAPI(title="RenewalDeck API", version="0.1.0")
SECRET_RE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|AKIA[A-Z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{8,})")


@app.exception_handler(RequestValidationError)
async def validation_handler(request, exc):
    # Never echo submitted values back (may contain secrets / NaN).
    return JSONResponse(status_code=422, content={"detail": "validation error"})


class ContractIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    counterparty: str
    type: str = "contract"
    startDate: Optional[date] = None
    endDate: Optional[date] = None
    noticeDays: Optional[int] = Field(default=None, ge=0)
    autoRenew: Optional[bool] = None
    autoRenewTermMonths: Optional[float] = Field(default=None, ge=0)
    annualValue: Optional[float] = Field(default=None, ge=0)
    currency: str = "UNKNOWN"
    upliftCapPct: Optional[float] = Field(default=None, ge=0)
    proposedAnnualValue: Optional[float] = Field(default=None, ge=0)
    owner: str = ""
    status: Literal["active", "terminated", "notice-given", "draft", "unknown"] = "active"
    link: str = ""
    notes: str = ""
    sample: bool = False
    source: str = "api"
    checkedAt: str = ""

    @field_validator("counterparty", "type", "owner", "notes", "link")
    @classmethod
    def no_secrets(cls, v):
        if isinstance(v, str) and SECRET_RE.search(v):
            raise ValueError("secret-shaped value rejected")
        return v

    @field_validator("annualValue", "proposedAnnualValue", "upliftCapPct", "autoRenewTermMonths")
    @classmethod
    def finite(cls, v):
        if v is not None and not math.isfinite(v):
            raise ValueError("non-finite number rejected")
        return v


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    contracts: list[ContractIn]
    today: date


def deadline(c: ContractIn):
    return c.endDate - timedelta(days=c.noticeDays) if c.endDate and c.noticeDays is not None else None


def state(c: ContractIn, today: date) -> str:
    if c.status == "terminated":
        return "terminated"
    if c.status == "notice-given":
        return "notice-given"
    if not c.endDate:
        return "unknown"
    if c.endDate < today:
        return "expired"
    dl = deadline(c)
    if dl is None:
        return "unknown"
    left = (dl - today).days
    if left < 0:
        return "notice-window-missed" if c.autoRenew is True else "decide-now" if c.autoRenew is False else "unknown"
    return "decide-now" if left <= 30 else "safe"


def uplift(c: ContractIn):
    if not c.annualValue or c.proposedAnnualValue is None or c.upliftCapPct is None:
        return {"verdict": "unknown", "pct": None, "maxAllowed": None}
    pct = (c.proposedAnnualValue - c.annualValue) / c.annualValue * 100
    return {"verdict": "ok" if pct <= c.upliftCapPct + 1e-9 else "breach",
            "pct": pct, "maxAllowed": c.annualValue * (1 + c.upliftCapPct / 100)}


@app.on_event("startup")
def startup():
    try:
        db.init()
    except Exception:
        pass


@app.get("/health")
def health():
    return {"app": "RenewalDeck", "version": "0.1.0", "llm_calls": 0}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    real = [c for c in payload.contracts if not c.sample]
    results, exposure, unknown_exposure = [], {}, 0
    for c in real:
        if c.startDate and c.endDate and c.endDate < c.startDate:
            raise HTTPException(status_code=422, detail="endDate before startDate")
        st, dl = state(c, payload.today), deadline(c)
        results.append({"id": c.id, "counterparty": c.counterparty, "state": st,
                        "decisionDeadline": dl.isoformat() if dl else None, "uplift": uplift(c)})
        if st in ("terminated", "notice-given", "expired") or c.status == "draft" or c.autoRenew is False:
            continue
        if c.autoRenew is None or c.annualValue is None or not re.fullmatch(r"[A-Z]{3}", c.currency or ""):
            unknown_exposure += 1
            continue
        exposure[c.currency] = exposure.get(c.currency, 0) + c.annualValue
    alerts = sum(1 for r in results if r["state"] in ("notice-window-missed", "decide-now"))
    unknowns = sum(1 for r in results if r["state"] == "unknown")
    try:
        db.init(); db.log_analysis(len(real), alerts, unknowns)
    except Exception:
        pass
    return {"contracts": results, "exposureByCurrency": exposure,
            "unknownExposureCount": unknown_exposure, "alerts": alerts, "unknowns": unknowns,
            "sampleExcluded": len(payload.contracts) - len(real)}
