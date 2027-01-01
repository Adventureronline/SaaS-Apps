import csv
import io
import math
import re
import uuid
from calendar import monthrange
from datetime import date, datetime, timezone
from urllib.parse import urlencode

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, field_validator

from .db import DB

VERSION = "0.3.0"
app = FastAPI(title="CloudBill API", version=VERSION)
db = DB()

ANOMALY_PCT = 50
ANOMALY_MIN_MONTHLY = 50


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
    sample: bool = False
    ref: str = ""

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


class SavingsAction(BaseModel):
    finding_key: str = ""
    title: str
    owner: str = ""
    status: str = "open"
    expected_monthly: float
    realised_monthly: float | None = None

    @field_validator("title")
    @classmethod
    def title_required(cls, v: str) -> str:
        if not (v or "").strip():
            raise ValueError("title required")
        return v.strip()[:300]

    @field_validator("status")
    @classmethod
    def status_known(cls, v: str) -> str:
        if v not in ("open", "done", "dismissed"):
            raise ValueError("status must be open/done/dismissed")
        return v

    @field_validator("expected_monthly", "realised_monthly")
    @classmethod
    def money_non_negative(cls, v):
        if v is not None and (not math.isfinite(v) or v < 0):
            raise ValueError("savings must be finite and >= 0")
        return v


def _rows():
    return [r for r in db.all() if not str(r.get("id", "")).startswith("act-")]


def _actions():
    return [r for r in db.all() if str(r.get("id", "")).startswith("act-")]


def row_key(r):
    return "|".join(str(r.get(k, "")).strip().lower() for k in
                    ("date", "provider", "service", "resource", "currency",
                     "team", "product", "env", "ref")) + f"|{float(r['amount']):.6f}"


@app.get("/health")
def health():
    return {"ok": True, "service": "cloudbill", "version": VERSION}


@app.post("/rows")
def add(r: Row):
    d = r.model_dump()
    # First real record clears sample rows; re-posting the same record
    # dedupes instead of doubling totals.
    existing = _rows()
    if not d["sample"]:
        for old in existing:
            if old.get("sample"):
                db.delete(old["id"])
        existing = [x for x in existing if not x.get("sample")]
        for old in existing:
            if row_key(old) == row_key(d):
                return {**old, "duplicate": True}
    d["id"] = uuid.uuid4().hex[:8]
    db.put(d["id"], d)
    return d


@app.get("/rows")
def rows():
    return _rows()


@app.put("/rows/{i}")
def update(i: str, r: Row):
    if not any(x["id"] == i for x in _rows()):
        raise HTTPException(404, "not found")
    d = r.model_dump()
    d["id"] = i
    d["sample"] = False  # an edited record is a real record
    for old in _rows():
        if old["id"] != i and not old.get("sample") and row_key(old) == row_key(d):
            raise HTTPException(409, "edit duplicates another record")
    db.put(i, d)
    return d


@app.delete("/rows/{i}")
def delete(i: str):
    if not db.delete(i):
        raise HTTPException(404, "not found")
    return {"deleted": i}


def coverage(month, rows_in_month):
    """Mirror of the client: rows all dated the 1st are monthly totals
    covering the whole month; dated line items cover first-to-last span.
    Growth is a daily run-rate ratio, never partial-vs-full."""
    year, mon = int(month[:4]), int(month[5:7])
    dim = monthrange(year, mon)[1]
    days = [int(r["date"][8:10]) for r in rows_in_month] or [1]
    aggregate = bool(rows_in_month) and all(d == 1 for d in days)
    covered = dim if aggregate else max(1, max(days) - min(days) + 1)
    total = sum(r["amount"] for r in rows_in_month)
    daily = total / covered if covered else 0
    return {
        "month": month, "total": total, "covered_days": covered,
        "days_in_month": dim, "partial": covered < dim,
        "monthly_aggregate": aggregate, "daily_rate": daily,
        "monthly_equivalent": daily * dim,
    }


def group(rows_in_month):
    groups = {}
    for r in rows_in_month:
        key = "|".join(str(r.get(k, "")).strip().lower()
                       for k in ("provider", "service", "resource"))
        groups.setdefault(key, []).append(r)
    return groups


@app.get("/attribution")
def attribution():
    rows = _rows()
    months = sorted({r["date"][:7] for r in rows})
    latest = months[-1] if months else ""
    cur = [r for r in rows if r["date"].startswith(latest)]
    monthly = [coverage(m, [r for r in rows if r["date"].startswith(m)]) for m in months]
    cur_cov = monthly[-1] if monthly else None
    prev_cov = monthly[-2] if len(monthly) > 1 else None
    total = sum(r["amount"] for r in cur)

    def by(k):
        m = {}
        for r in cur:
            key = r.get(k) or "Untagged"
            m[key] = m.get(key, 0) + r["amount"]
        return [{"name": k, "amount": v} for k, v in sorted(m.items(), key=lambda x: -x[1])]

    # Findings grouped by resource: hourly line items make one finding
    # priced over the covered period, with a run-rate monthly equivalent.
    findings = []
    if cur_cov:
        covered, dim = cur_cov["covered_days"], cur_cov["days_in_month"]
        for key, lines in group(cur).items():
            head = lines[0]
            cost = sum(r["amount"] for r in lines)
            monthly_eq = cost / covered * dim
            label = (f"{cost:.0f} over {covered} days (~{monthly_eq:.0f}/mo run-rate)"
                     if cur_cov["partial"] else f"{cost:.0f}/mo")
            untagged = [r for r in lines if not r.get("team") or not r.get("product") or not r.get("env")]
            if untagged:
                ucost = sum(r["amount"] for r in untagged)
                findings.append({
                    "key": f"untagged|{key}", "kind": "untagged", "sev": "HIGH",
                    "resource": head["resource"], "lines": len(untagged), "cost": ucost,
                    "monthly_equivalent": ucost / covered * dim,
                    "text": f"Untagged {head['resource']} {label}"})
            if all(r.get("utilization") is not None for r in lines) and cost > 0:
                util = sum(r["utilization"] * r["amount"] for r in lines) / cost
                if util < 10:
                    findings.append({
                        "key": f"idle|{key}", "kind": "idle", "sev": "HIGH",
                        "resource": head["resource"], "lines": len(lines), "cost": cost,
                        "monthly_equivalent": monthly_eq,
                        "text": f"Idle {head['resource']} at {util:.0f}% {label}"})
                elif util < 30:
                    findings.append({
                        "key": f"low-use|{key}", "kind": "low-use", "sev": "MEDIUM",
                        "resource": head["resource"], "lines": len(lines), "cost": cost,
                        "monthly_equivalent": monthly_eq,
                        "text": f"Low use {head['resource']} at {util:.0f}% {label}"})
    findings.sort(key=lambda f: (f["sev"] != "HIGH", -f["monthly_equivalent"]))

    # Like-for-like growth; null (unknown) with no previous month.
    growth = None
    if prev_cov and prev_cov["daily_rate"] > 0 and cur_cov and cur_cov["covered_days"]:
        growth = (cur_cov["daily_rate"] / prev_cov["daily_rate"] - 1) * 100
    capped = 0 if growth is None else max(-20, min(30, growth))
    forecast = []
    if latest and cur_cov:
        year, mon = int(latest[:4]), int(latest[5:7])
        for i in range(1, 7):
            y, m = year + (mon - 1 + i) // 12, (mon - 1 + i) % 12 + 1
            forecast.append({
                "month": f"{y:04d}-{m:02d}",
                "total": cur_cov["daily_rate"] * monthrange(y, m)[1] * (1 + capped / 100) ** i,
            })

    anomalies = []
    if cur_cov:
        prev_groups = group([r for r in rows if r["date"].startswith(prev_cov["month"])]) if prev_cov else {}
        for key, lines in group(cur).items():
            head = lines[0]
            current_daily = sum(r["amount"] for r in lines) / cur_cov["covered_days"]
            prev_lines = prev_groups.get(key)
            if not prev_cov or not prev_lines:
                anomalies.append({
                    "key": key, "resource": head["resource"], "status": "unknown",
                    "pct": None, "current_daily": current_daily,
                    "previous_daily": None, "delta_monthly": None})
                continue
            previous_daily = sum(r["amount"] for r in prev_lines) / prev_cov["covered_days"]
            pct = (current_daily / previous_daily - 1) * 100 if previous_daily > 0 else None
            delta = (current_daily - previous_daily) * cur_cov["days_in_month"]
            anomalies.append({
                "key": key, "resource": head["resource"],
                "status": "spike" if pct is not None and pct >= ANOMALY_PCT and delta >= ANOMALY_MIN_MONTHLY else "ok",
                "pct": pct, "current_daily": current_daily,
                "previous_daily": previous_daily, "delta_monthly": delta})

    return {
        "month": latest,
        "total": total,
        "coverage": cur_cov,
        "previous_coverage": prev_cov,
        "growth": growth,
        "confidence": ("unknown" if not months else "low" if not prev_cov
                       else "medium" if cur_cov["partial"] or prev_cov["partial"] else "high"),
        "monthly": monthly,
        "forecast": forecast,
        "by_team": by("team"),
        "by_product": by("product"),
        "by_env": by("env"),
        "findings": findings,
        "anomalies": anomalies,
    }


@app.post("/actions")
def add_action(a: SavingsAction):
    d = a.model_dump()
    d["id"] = "act-" + uuid.uuid4().hex[:8]
    d["created_at"] = d["updated_at"] = datetime.now(timezone.utc).isoformat()
    db.put(d["id"], d)
    return d


@app.get("/actions")
def list_actions():
    actions = _actions()
    done = [a for a in actions if a["status"] == "done"]
    return {
        "actions": actions,
        "expected_open_monthly": sum(a["expected_monthly"] for a in actions if a["status"] == "open"),
        "realised_monthly": sum(a["realised_monthly"] or 0 for a in done),
        "realised_unknown": sum(1 for a in done if a["realised_monthly"] is None),
    }


@app.put("/actions/{i}")
def update_action(i: str, a: SavingsAction):
    existing = next((x for x in _actions() if x["id"] == i), None)
    if not existing:
        raise HTTPException(404, "not found")
    d = a.model_dump()
    d["id"] = i
    d["created_at"] = existing.get("created_at", "")
    d["updated_at"] = datetime.now(timezone.utc).isoformat()
    db.put(i, d)
    return d


@app.delete("/actions/{i}")
def delete_action(i: str):
    if not i.startswith("act-") or not db.delete(i):
        raise HTTPException(404, "not found")
    return {"deleted": i}


def guard(cell):
    """Spreadsheet formula-injection guard for exported cells."""
    s = str(cell)
    return "'" + s if re.match(r"^\s*[=+\-@\t\r]", s) else s


@app.get("/export.csv")
def export_csv():
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["date", "provider", "service", "resource", "amount", "currency",
                "team", "product", "env", "utilization", "tags", "sample"])
    for r in _rows():
        w.writerow([guard(r.get(k, "")) for k in
                    ("date", "provider", "service", "resource", "amount", "currency",
                     "team", "product", "env", "utilization", "tags")]
                   + ["true" if r.get("sample") else "false"])
    return Response(buf.getvalue(), media_type="text/csv")


def build_azure_price_url(sku, region, currency="USD"):
    """Validated Azure Retail Prices query (no key). Strict allowlists so
    no quote/operator can reach the OData filter; None = refuse."""
    sku, region, currency = sku.strip(), region.strip().lower(), currency.strip().upper()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", sku):
        return None
    if not re.fullmatch(r"[a-z][a-z0-9]{1,29}", region):
        return None
    if not re.fullmatch(r"[A-Z]{3}", currency):
        return None
    filt = (f"armSkuName eq '{sku}' and armRegionName eq '{region}' "
            "and priceType eq 'Consumption' and isPrimaryMeterRegion eq true")
    params = urlencode({"api-version": "2023-01-01-preview",
                        "currencyCode": currency, "$filter": filt})
    return f"https://prices.azure.com/api/retail/prices?{params}"


def monthly_from_unit(price, unit):
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(hours?|days?|months?)", (unit or "").strip(), re.I)
    if not m or not math.isfinite(price) or price < 0:
        return None
    qty = float(m.group(1))
    if qty <= 0:
        return None
    per = price / qty
    kind = m.group(2).lower()
    if kind.startswith("hour"):
        return per * 730
    if kind.startswith("day"):
        return per * 365 / 12
    return per


@app.get("/rightsizing/azure-url")
def azure_url(sku: str, region: str, currency: str = "USD"):
    url = build_azure_price_url(sku, region, currency)
    if not url:
        raise HTTPException(422, "invalid sku/region/currency — price unknown")
    return {"url": url, "source": "Azure Retail Prices API (prices.azure.com)",
            "note": "AWS Price List is bulk/signed only; no AWS price is invented."}
