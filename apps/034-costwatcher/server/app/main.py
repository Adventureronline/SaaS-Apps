"""CostWatcher API — mirrors anomaly/projection/budget logic. Zero AI calls.
No key handling: payloads carrying key/secret fields are rejected."""
import calendar, re, statistics
from datetime import date
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from .db import conn, init

app = FastAPI(title="CostWatcher API", version="0.1.0")
init()
SECRET = re.compile(r"(api[_-]?key|secret|password|access[_-]?token|private[_-]?key|credential)", re.I)

class Entry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: str; provider: str; service: str
    quantity: float | None = None; unit: str = ""
    cost: float; currency: str = "UNKNOWN"; owner: str = ""; tag: str = ""; sample: bool = False

class Budget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str; service: str = ""; monthlyLimit: float; currency: str = "USD"; alertPct: float = 80

class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entries: list[Entry]; budgets: list[Budget] = Field(default_factory=list); today: str

def _valid(d: str):
    try:
        y, m, dd = map(int, d[:10].split("-")); date(y, m, dd); return f"{y:04d}-{m:02d}-{dd:02d}"
    except Exception:
        return None

def _real(entries):
    return [e for e in entries if not e.sample and _valid(e.date)]

def anomalies(entries, ratio_threshold=2.0):
    groups = {}
    for e in _real(entries):
        groups.setdefault((e.provider, e.service, e.currency), {}).setdefault(e.date, 0.0)
        groups[(e.provider, e.service, e.currency)][e.date] = round(groups[(e.provider, e.service, e.currency)][e.date] + e.cost, 2)
    out = []
    for (provider, service, currency), days in groups.items():
        dates = sorted(days)
        for i, d in enumerate(dates):
            prior = [days[x] for x in dates[max(0, i - 14):i]]
            if len(prior) < 5:
                continue
            med = statistics.median(prior); cost = days[d]
            if med <= 0:
                if cost > 0:
                    out.append({"provider": provider, "service": service, "currency": currency, "date": d, "cost": cost,
                                "baselineMedian": med, "ratio": None, "excess": None, "kind": "new-spend"})
                continue
            if cost / med >= ratio_threshold and cost - med >= 1:
                out.append({"provider": provider, "service": service, "currency": currency, "date": d, "cost": cost,
                            "baselineMedian": round(med, 2), "ratio": round(cost / med, 2), "excess": round(cost - med, 2), "kind": "spike"})
    return sorted(out, key=lambda a: a["date"], reverse=True)

def projection(entries, currency, today, match=None):
    ym = today[:7]; dim = calendar.monthrange(int(ym[:4]), int(ym[5:7]))[1]
    rows = [e for e in _real(entries) if e.currency == currency and e.date.startswith(ym) and (match is None or match(e))]
    future = [e for e in rows if e.date > today]; past = [e for e in rows if e.date <= today]
    mtd = round(sum(e.cost for e in past), 2)
    covered = max((int(e.date[8:10]) for e in past), default=0)
    if not past or covered == 0:
        return {"currency": currency, "monthToDate": mtd, "coveredDays": 0, "daysInMonth": dim,
                "dailyRate": None, "projected": None, "confidence": "unknown", "futureDated": len(future)}
    rate = mtd / covered
    return {"currency": currency, "monthToDate": mtd, "coveredDays": covered, "daysInMonth": dim,
            "dailyRate": round(rate, 2), "projected": round(mtd + rate * (dim - covered), 2),
            "confidence": "ok" if covered >= 7 else "low", "futureDated": len(future)}

def budget_status(entries, b: Budget, today):
    match = lambda e: e.provider.lower() == b.provider.lower() and (not b.service or e.service.lower() == b.service.lower())
    p = projection(entries, b.currency, today, match)
    if b.monthlyLimit <= 0:
        return {"provider": b.provider, "service": b.service, "spent": p["monthToDate"], "pct": None, "projected": p["projected"], "status": "unknown"}
    pct = round(p["monthToDate"] / b.monthlyLimit * 100, 2)
    status = ("over" if p["monthToDate"] > b.monthlyLimit else
              "projected-over" if p["projected"] is not None and p["projected"] > b.monthlyLimit else
              "warn" if pct >= b.alertPct else "ok")
    return {"provider": b.provider, "service": b.service, "spent": p["monthToDate"], "pct": pct, "projected": p["projected"], "status": status}

@app.get("/health")
def health():
    return {"app": "CostWatcher", "version": "0.1.0", "llm_calls": 0}

@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    if not _valid(payload.today):
        raise HTTPException(422, "today must be YYYY-MM-DD")
    totals = {}
    for e in _real(payload.entries):
        totals[e.currency] = round(totals.get(e.currency, 0) + e.cost, 2)
    an = anomalies(payload.entries)
    result = {"totalsByCurrency": totals,
              "projections": [projection(payload.entries, c, payload.today) for c in totals],
              "anomalies": an,
              "budgets": [budget_status(payload.entries, b, payload.today) for b in payload.budgets]}
    with conn() as c:
        c.execute("INSERT INTO analysis_log(entries, anomalies, budgets) VALUES (?,?,?)",
                  (len(_real(payload.entries)), len(an), len(payload.budgets)))
        c.commit()
    return result
