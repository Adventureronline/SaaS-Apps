import math
import re
import uuid
from datetime import date

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, field_validator

from .db import DB

app = FastAPI(title="CloudBill API")
db = DB()


class Row(BaseModel):
    date: str
    provider: str
    service: str
    resource: str
    amount: float
    currency: str = "USD"
    team: str = ""
    product: str = ""
    env: str = ""
    utilization: float | None = None
    tags: str = ""

    @field_validator("amount")
    @classmethod
    def amount_must_be_positive(cls, v: float) -> float:
        if not math.isfinite(v) or v <= 0:
            raise ValueError("amount must be a positive, finite charge")
        return v

    @field_validator("utilization")
    @classmethod
    def utilization_in_range(cls, v: float | None) -> float | None:
        if v is not None and (not math.isfinite(v) or v < 0 or v > 100):
            raise ValueError("utilization must be between 0 and 100")
        return v

    @field_validator("date")
    @classmethod
    def date_must_be_iso(cls, v: str) -> str:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v or ""):
            raise ValueError("date must be YYYY-MM-DD")
        date.fromisoformat(v)  # raises on impossible dates like 2026-02-30
        return v

    @field_validator("currency")
    @classmethod
    def currency_must_be_code(cls, v: str) -> str:
        code = (v or "").strip().upper()
        if not re.fullmatch(r"[A-Z]{3}", code):
            raise ValueError("currency must be a 3-letter code")
        return code


@app.get("/health")
def health():
    return {"ok": True, "service": "cloudbill"}


@app.post("/rows")
def add(r: Row):
    d = r.model_dump()
    d["id"] = uuid.uuid4().hex[:8]
    db.put(d["id"], d)
    return d


@app.get("/rows")
def rows():
    return db.all()


@app.delete("/rows/{i}")
def delete(i: str):
    if not db.delete(i):
        raise HTTPException(404, "not found")
    return {"deleted": i}


@app.get("/attribution")
def attribution():
    rows = db.all()
    months = sorted({r["date"][:7] for r in rows})
    latest = months[-1] if months else ""
    cur = [r for r in rows if r["date"].startswith(latest)]

    def by(k):
        m = {}
        for r in cur:
            key = r.get(k) or "Untagged"
            m[key] = m.get(key, 0) + r["amount"]
        return [{"name": k, "amount": v} for k, v in sorted(m.items(), key=lambda x: -x[1])]

    findings = []
    for r in cur:
        if not r.get("team") or not r.get("product") or not r.get("env"):
            findings.append({"sev": "HIGH", "text": f"Untagged {r['resource']} {r['amount']}/mo"})
        if r.get("utilization") is not None and r["utilization"] < 10:
            findings.append({"sev": "HIGH", "text": f"Idle {r['resource']} at {r['utilization']}%"})
    return {
        "month": latest,
        "total": sum(r["amount"] for r in cur),
        "by_team": by("team"),
        "by_product": by("product"),
        "by_env": by("env"),
        "findings": findings,
    }
