"""CostWatcher API v0.2.0 — mirrors anomaly/projection/budget logic. Zero AI calls.
No key handling: secret-named fields AND secret-shaped values are rejected;
NaN/Infinity rejected. Full-precision money (no round-to-cents)."""
import calendar
import math
import re
import statistics
from datetime import date, timedelta
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .db import init, log_analysis

app = FastAPI(title="CostWatcher API", version="0.2.0")
init()

SECRET_KEY = re.compile(r"(api[_-]?key|secret|password|passwd|access[_-]?token|private[_-]?key|credential|authorization)", re.I)
SECRET_VAL = re.compile(r"(sk-[A-Za-z0-9_-]{12,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{12,}|AIza[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})")


def _scan_secrets(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if SECRET_KEY.search(str(k)):
                raise ValueError("secret fields are not accepted")
            _scan_secrets(v)
    elif isinstance(obj, list):
        for v in obj:
            _scan_secrets(v)
    elif isinstance(obj, str) and SECRET_VAL.search(obj):
        raise ValueError("secret-shaped values are not accepted")


class Entry(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    date: str
    provider: str
    service: str
    quantity: float | None = None
    unit: str = ""
    cost: float
    currency: str = "UNKNOWN"
    owner: str = ""
    tag: str = ""
    sample: bool = False
    chargeType: Literal["usage", "credit", "oneoff", "tax", "unknown"] | None = None
    granularity: Literal["day", "hour", "month", "period"] | None = None
    estimate: bool = False

    @field_validator("cost", "quantity")
    @classmethod
    def _finite(cls, v):
        if v is not None and not math.isfinite(v):
            raise ValueError("must be finite")
        return v


class Budget(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    provider: str
    service: str = ""
    monthlyLimit: float
    currency: str = "USD"
    alertPct: float = 80
    sample: bool = False


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    entries: list[Entry]
    budgets: list[Budget] = Field(default_factory=list)
    today: str
    ratioThreshold: float = 2.0
    minExcess: float = 1.0

    @model_validator(mode="before")
    @classmethod
    def _no_secrets(cls, data):
        _scan_secrets(data)
        return data


def _valid(d: str):
    try:
        y, m, dd = map(int, d[:10].split("-"))
        date(y, m, dd)
        return f"{y:04d}-{m:02d}-{dd:02d}"
    except Exception:
        return None


def _real(entries, today=None):
    return [e for e in entries if not e.sample and _valid(e.date) and (today is None or e.date <= today)]


def _clean(n: float) -> float:
    return round(n, 9)


def anomalies(entries, today, ratio_threshold=2.0, min_excess=1.0):
    groups = {}
    for e in _real(entries, today):
        key = (e.provider.lower(), e.service.lower(), e.currency)
        g = groups.setdefault(key, {"provider": e.provider, "service": e.service,
                                    "currency": e.currency, "days": {}})
        g["days"].setdefault(e.date, []).append(e)
    out = []
    for g in groups.values():
        present = sorted(g["days"])
        first = date.fromisoformat(present[0])
        last = date.fromisoformat(today)  # today counts for spikes; drop needs complete day
        if last < first:
            continue

        def gross(d):
            return _clean(sum(e.cost for e in g["days"].get(d.isoformat(), []) if e.cost > 0))

        dropped = False
        d = first
        while d <= last:
            prior = [gross(d - timedelta(days=i + 1)) for i in range(14)
                     if d - timedelta(days=i + 1) >= first]
            if len(prior) >= 5:
                med = statistics.median(prior)  # credits never lower baseline
                cost = gross(d)
                base = {"provider": g["provider"], "service": g["service"],
                        "currency": g["currency"], "date": d.isoformat(), "cost": cost}
                if cost == 0 and med >= min_excess and med > 0 and d < date.fromisoformat(today):
                    if not dropped:
                        out.append({**base, "baselineMedian": med, "ratio": 0,
                                    "excess": _clean(-med), "kind": "drop-to-zero"})
                    dropped = True
                else:
                    if cost > 0:
                        dropped = False
                    if med <= 0:
                        if cost >= min_excess:
                            out.append({**base, "baselineMedian": med, "ratio": None,
                                        "excess": None, "kind": "new-spend"})
                    elif cost / med >= ratio_threshold and cost - med >= min_excess:
                        out.append({**base, "baselineMedian": med, "ratio": _clean(cost / med),
                                    "excess": _clean(cost - med), "kind": "spike"})
            d += timedelta(days=1)
    return sorted(out, key=lambda a: a["date"], reverse=True)


def projection(entries, currency, today, match=None):
    ym = today[:7]
    dim = calendar.monthrange(int(ym[:4]), int(ym[5:7]))[1]
    rows = [e for e in _real(entries) if e.currency == currency and e.date.startswith(ym)
            and (match is None or match(e))]
    future = [e for e in rows if e.date > today]
    past = [e for e in rows if e.date <= today]
    mtd = _clean(sum(e.cost for e in past))
    base = {"currency": currency, "monthToDate": mtd, "coveredDays": 0, "daysInMonth": dim,
            "dailyRate": None, "projected": None, "confidence": "unknown",
            "futureDated": len(future), "stale": False,
            "lastDate": max((e.date for e in past), default=None),
            "excludedFromRunRate": 0, "monthlyRow": False}
    if not past:
        return base
    monthly = [e for e in past if e.granularity == "month"]
    daily = [e for e in past if e.granularity != "month"]
    base["monthlyRow"] = bool(monthly)
    base["coveredDays"] = len({e.date for e in daily})  # distinct elapsed days
    stale = base["lastDate"] < (date.fromisoformat(today) - timedelta(days=7)).isoformat() \
        and int(today[8:10]) < dim
    base["stale"] = stale
    if not daily:  # single monthly row: already the month, never x31
        return {**base, "coveredDays": dim, "projected": mtd, "confidence": "low"}
    recurring = [e for e in daily if e.chargeType not in ("oneoff", "credit") and e.cost >= 0]
    base["excludedFromRunRate"] = _clean(
        mtd - sum(e.cost for e in recurring) - sum(e.cost for e in monthly))
    if stale:
        return base
    recurring_days = len({e.date for e in recurring}) or base["coveredDays"]
    rate = sum(e.cost for e in recurring) / recurring_days
    elapsed = min(int(today[8:10]), dim)
    return {**base, "dailyRate": _clean(rate),
            "projected": _clean(mtd + rate * max(0, dim - elapsed)),
            "confidence": "ok" if base["coveredDays"] >= 7 else "low"}


def budget_status(entries, b: Budget, today):
    match = lambda e: e.provider.lower() == b.provider.lower() and (  # noqa: E731
        not b.service or e.service.lower() == b.service.lower())
    p = projection(entries, b.currency, today, match)
    out = {"provider": b.provider, "service": b.service, "spent": p["monthToDate"],
           "pct": None, "projected": p["projected"], "status": "unknown"}
    if b.sample:
        return {**out, "reason": "sample budget"}
    if not (b.monthlyLimit > 0 and math.isfinite(b.monthlyLimit)) or not (0 <= b.alertPct <= 100) \
            or len(b.currency) != 3:
        return {**out, "reason": "invalid budget"}
    matching = [e for e in _real(entries) if match(e)]
    this_month = [e for e in matching if e.currency == b.currency
                  and e.date.startswith(today[:7]) and e.date <= today]
    if not this_month:
        others = sorted({e.currency for e in matching if e.currency != b.currency})
        if others:
            return {**out, "reason": f"data is in {', '.join(others)}, budget in {b.currency}",
                    "currencyMismatch": others}
        return {**out, "reason": "no matching data this month"}
    pct = _clean(p["monthToDate"] / b.monthlyLimit * 100)
    if p["monthToDate"] > b.monthlyLimit:
        return {**out, "pct": pct, "status": "over"}
    if p["stale"]:
        return {**out, "pct": pct, "reason": "data stale (>7 days old)"}
    status = ("projected-over" if p["projected"] is not None and p["projected"] > b.monthlyLimit
              else "warn" if pct >= b.alertPct else "ok")
    return {**out, "pct": pct, "status": status}


@app.exception_handler(RequestValidationError)
async def _validation_handler(request: Request, exc: RequestValidationError):
    # Sanitized: error payloads may echo NaN/Infinity inputs, which are not JSON.
    detail = [{"loc": [str(x) for x in e.get("loc", [])], "msg": str(e.get("msg", "invalid")),
               "type": str(e.get("type", "value_error"))} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": detail})


@app.get("/health")
def health():
    return {"app": "CostWatcher", "version": "0.2.0", "llm_calls": 0}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    if not _valid(payload.today):
        raise HTTPException(422, "today must be YYYY-MM-DD")
    totals, gross, credits = {}, {}, {}
    for e in _real(payload.entries, payload.today):  # future excluded
        totals[e.currency] = _clean(totals.get(e.currency, 0) + e.cost)
        if e.cost < 0:
            credits[e.currency] = _clean(credits.get(e.currency, 0) + e.cost)
        else:
            gross[e.currency] = _clean(gross.get(e.currency, 0) + e.cost)
    an = anomalies(payload.entries, payload.today, payload.ratioThreshold, payload.minExcess)
    result = {
        "totalsByCurrency": totals,
        "grossByCurrency": gross,
        "creditsByCurrency": credits,
        "futureDated": len([e for e in _real(payload.entries) if e.date > payload.today]),
        "projections": [projection(payload.entries, c, payload.today) for c in sorted({e.currency for e in _real(payload.entries)})],
        "anomalies": an,
        "budgets": [budget_status(payload.entries, b, payload.today) for b in payload.budgets],
    }
    log_analysis(len(_real(payload.entries)), len(an), len(payload.budgets))
    return result
