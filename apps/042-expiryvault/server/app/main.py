"""ExpiryVault API — mirrors client assess/forecast. Counts-only logging.
Sensitive numbers: last4 only; full card/passport-style numbers rejected 422."""
import re
from datetime import date, timedelta
from typing import Literal, Optional
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, field_validator
from .db import init, log_analysis

app = FastAPI(title="ExpiryVault API", version="0.1.0")
SECRET = re.compile(r"(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|\b(?:\d[ -]?){12,}\d\b)")

class Doc(BaseModel):
    model_config = {"extra": "forbid"}
    title: str
    category: str = "unknown"
    holder: str = ""
    last4: str = Field(default="", max_length=4)
    expires_on: Optional[date] = None
    lifetime: bool = False
    lead_days: Optional[int] = Field(default=None, ge=0)
    renewal_cost: Optional[float] = Field(default=None, ge=0)
    currency: str = ""
    status: Literal["active", "renewed", "archived", "unknown"] = "active"
    superseded_by: str = ""
    sample: bool = False

    @field_validator("title", "holder", "last4")
    @classmethod
    def no_secrets(cls, v: str) -> str:
        if SECRET.search(v or ""):
            raise ValueError("secret/full number refused — last4 only")
        return v

class AnalyzeIn(BaseModel):
    model_config = {"extra": "forbid"}
    documents: list[Doc]
    today: Optional[date] = None

def assess(d: Doc, today: date):
    if d.status == "archived":
        return "archived", None
    if d.status == "renewed" or d.superseded_by:
        return "superseded", None
    if d.lifetime:
        return "lifetime", None
    if not d.expires_on:
        return "unknown", None
    lead = d.lead_days if d.lead_days is not None else 30
    renew_by = d.expires_on - timedelta(days=lead)
    if d.expires_on < today:
        return "overdue", renew_by
    if renew_by <= today:
        return "renew-now", renew_by
    if (renew_by - today).days <= 30:
        return "expiring", renew_by
    return "ok", renew_by

@app.on_event("startup")
def _startup():
    try: init()
    except Exception: pass

@app.get("/health")
def health():
    return {"ok": True, "app": "expiryvault", "version": "0.1.0"}

@app.post("/analyze")
def analyze(body: AnalyzeIn):
    today = body.today or date.today()
    real = [d for d in body.documents if not d.sample]
    counts, forecast, unknown_cost, unknown_date = {}, {}, 0, 0
    items = []
    for d in real:
        state, renew_by = assess(d, today)
        counts[state] = counts.get(state, 0) + 1
        items.append({"title": d.title, "state": state,
                      "renew_by": renew_by.isoformat() if renew_by else None,
                      "expires_on": d.expires_on.isoformat() if d.expires_on else None})
        if state in ("superseded", "archived", "lifetime"):
            continue
        if not d.expires_on:
            unknown_date += 1
        elif d.renewal_cost is None:
            unknown_cost += 1
        else:
            key = f"{d.expires_on.year} {d.currency or 'UNKNOWN'}"
            forecast[key] = round(forecast.get(key, 0) + d.renewal_cost, 2)
    try: log_analysis(len(real), counts.get("overdue", 0), counts.get("renew-now", 0) + counts.get("expiring", 0))
    except Exception: pass
    return {"total": len(real), "counts": counts, "items": items,
            "forecast": [{"period": k, "total": v} for k, v in sorted(forecast.items())],
            "unknown_cost": unknown_cost, "unknown_date": unknown_date}
