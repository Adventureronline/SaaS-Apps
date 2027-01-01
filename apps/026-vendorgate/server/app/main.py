"""VendorGate API — mirrors the app's verdict engine. Zero LLM calls, secret-free.
Unknown NEVER passes: unknown training/retention/DPA/evidence yields
INSUFFICIENT EVIDENCE (sensitive data) or a condition (public-only)."""
import json, re
from datetime import date
from typing import Literal, Optional
from fastapi import FastAPI
from pydantic import BaseModel, Field
from .db import conn, init

app = FastAPI(title="VendorGate API", version="0.2.0")
SENSITIVE = {"personal", "financial", "health"}
DATA_CLASSES = {"personal", "financial", "health", "source-code", "internal", "public"}
Tri = Literal["yes", "no", "unknown"]


class Assessment(BaseModel):
    id: str
    vendor: str = Field(min_length=1, max_length=120)
    product: str = ""
    data_classes: list[str] = []
    training: Tri = "unknown"
    retention_days: Optional[int] = Field(default=None, ge=0)
    subprocessors: Optional[str] = None
    evidence_expiry: str = ""
    dpa: Tri = "unknown"
    region: str = ""
    exit_plan: Tri = "unknown"
    human_review: Tri = "unknown"
    criticality: Literal["low", "medium", "high"] = "medium"
    evidence_url: str = ""
    assessed_by: str = ""
    signoff_date: str = ""
    signoff_verdict: Optional[Literal["APPROVE", "APPROVE WITH CONDITIONS", "BLOCK",
                                      "INSUFFICIENT EVIDENCE"]] = None
    max_retention_days: int = Field(default=30, ge=0)
    evidence_warn_days: int = Field(default=30, ge=0)


def _valid_date(s: str) -> date | None:
    """Strict YYYY-MM-DD real calendar date (2027-02-31 / 20271201 invalid)."""
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s or ""):
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def evaluate(a: Assessment, today: date | None = None) -> dict:
    today = today or date.today()
    r = []
    classes = [c.strip().lower().replace(" ", "-").replace("_", "-") for c in a.data_classes]
    sensitive = [c for c in classes if c in SENSITIVE]
    unknown_cls = [c for c in classes if c not in DATA_CLASSES]
    non_public = [c for c in classes if c != "public"]
    only_public = bool(classes) and not non_public
    if not classes:
        r.append(("insufficient", "Data classes sent are not recorded — cannot gate what is not declared."))
    if unknown_cls:
        r.append(("insufficient", f"Unrecognised data class(es): {', '.join(unknown_cls)} — treated as UNKNOWN, never assumed public or safe. Map to a known class ({'/'.join(sorted(DATA_CLASSES))}) or confirm what is actually sent."))
    if a.training == "yes" and sensitive:
        r.append(("block", f"Trains on your data and you send sensitive data ({', '.join(sensitive)})."))
    elif a.training == "yes" and non_public:
        r.append(("condition", f"Trains on your data ({', '.join(non_public)} sent) — get a contractual no-train carve-out or accept in writing."))
    elif a.training == "yes" and only_public:
        r.append(("pass", "Trains on data, but only public data is sent."))
    elif a.training == "yes":
        r.append(("insufficient", "Trains on your data and the data classes sent are not recorded — cannot claim only public data is sent."))
    elif a.training == "unknown" and sensitive:
        r.append(("insufficient", f"Training use unknown while sensitive data is sent ({', '.join(sensitive)}) — get the answer in writing."))
    elif a.training == "unknown" and non_public:
        r.append(("insufficient", "Training use unknown — unknown never passes the gate."))
    elif a.training == "unknown" and only_public:
        r.append(("condition", "Training use unknown (public data only) — confirm before sending anything more."))
    elif a.training == "unknown":
        r.append(("insufficient", "Training use unknown and data classes are not recorded — unknown never passes the gate."))
    else:
        r.append(("pass", "No training on your data."))
    if a.dpa == "no" and sensitive:
        r.append(("block", f"No DPA signed while sensitive data is sent ({', '.join(sensitive)})."))
    elif a.dpa == "no" and non_public:
        r.append(("condition", "No DPA signed — sign one before go-live."))
    elif a.dpa == "unknown" and sensitive:
        r.append(("insufficient", "DPA status unknown while sensitive data is sent."))
    elif a.dpa == "no" and only_public:
        r.append(("pass", "No DPA signed, but only public data is sent — sign one before sending anything more."))
    elif a.dpa == "no":
        r.append(("insufficient", "No DPA signed and data classes are not recorded — cannot tell whether a DPA is required."))
    elif a.dpa == "unknown" and non_public:
        r.append(("condition", "DPA status unknown — confirm before signing."))
    elif a.dpa == "unknown" and only_public:
        r.append(("condition", "DPA status unknown (public data only) — confirm before sending anything more."))
    elif a.dpa == "unknown":
        r.append(("insufficient", "DPA status unknown and data classes are not recorded — unknown never passes the gate."))
    elif a.dpa == "yes":
        r.append(("pass", "DPA signed."))
    a.evidence_expiry = a.evidence_expiry.strip()
    if not a.evidence_expiry:
        r.append(("insufficient", "No SOC 2 / ISO evidence expiry recorded — evidence currency unknown."))
    else:
        exp = _valid_date(a.evidence_expiry)
        if exp is None:
            r.append(("insufficient", f'Evidence expiry "{a.evidence_expiry}" is not a valid date — evidence currency UNKNOWN, never treated as current. Record the real SOC 2 / ISO expiry date.'))
        else:
            d = (exp - today).days
            if d < 0 and a.criticality == "high":
                r.append(("block", f"Evidence expired {-d} day(s) ago ({a.evidence_expiry}) and criticality is high."))
            elif d < 0:
                r.append(("condition", f"Evidence expired {-d} day(s) ago ({a.evidence_expiry}) — obtain current report."))
            elif d <= a.evidence_warn_days:
                r.append(("condition", f"Evidence expires in {d} day(s) ({a.evidence_expiry}) — diary the renewal."))
            else:
                r.append(("pass", f"Evidence current until {a.evidence_expiry}."))
    if a.retention_days is None:
        r.append(("insufficient", "Retention period unknown — unknown never passes the gate."))
    elif a.retention_days > a.max_retention_days:
        r.append(("condition", f"Retention {a.retention_days}d exceeds policy max {a.max_retention_days}d."))
    else:
        r.append(("pass", f"Retention {a.retention_days}d within policy max {a.max_retention_days}d."))
    if not a.subprocessors:
        r.append(("condition", "Subprocessors unknown — obtain the subprocessor list."))
    else:
        r.append(("pass", f"Subprocessors declared: {a.subprocessors}."))
    if a.exit_plan == "no" and a.criticality == "high":
        r.append(("condition", "No exit/export plan at high criticality — lock-in risk."))
    elif a.exit_plan == "no":
        r.append(("condition", "No exit/export plan."))
    elif a.exit_plan == "unknown":
        r.append(("condition", "Exit/export plan unknown — confirm data export and deletion on exit."))
    else:
        r.append(("pass", "Exit/export plan in place."))
    if a.human_review == "no" and a.criticality == "high":
        r.append(("condition", "No human review at high criticality."))
    elif a.human_review == "no":
        r.append(("condition", "No human review — add a human check or record why unchecked output is safe here."))
    elif a.human_review == "unknown":
        r.append(("condition", "Human review unknown."))
    elif a.human_review == "yes":
        r.append(("pass", "Human review in the loop."))
    if not a.region or a.region.lower() == "unknown":
        r.append(("condition", "Data region unknown."))
    else:
        r.append(("pass", f"Data region: {a.region}."))
    levels = {x[0] for x in r}
    status = ("BLOCK" if "block" in levels else
              "INSUFFICIENT EVIDENCE" if "insufficient" in levels else
              "APPROVE WITH CONDITIONS" if "condition" in levels else "APPROVE")
    sign_off = None
    drift = None
    if a.assessed_by.strip() and a.signoff_verdict:
        if _valid_date(a.signoff_date):
            sign_off = {"assessed_by": a.assessed_by.strip(), "date": a.signoff_date,
                        "verdict": a.signoff_verdict}
    if sign_off and status != sign_off["verdict"]:
        drift = (f"Verdict drift: signed off as {sign_off['verdict']} by {sign_off['assessed_by']} "
                 f"on {sign_off['date']}, now {status} — re-assess and re-sign before relying on that sign-off.")
    return {"status": status, "reasons": [{"level": lv, "text": tx} for lv, tx in r],
            "sign_off": sign_off, "drift": drift}


@app.get("/health")
def health():
    return {"ok": True, "service": "vendorgate", "version": "0.2.0", "llm_calls": 0}


@app.post("/evaluate")
def evaluate_only(a: Assessment):
    return {"vendor": a.vendor, **evaluate(a)}


@app.post("/assessments", status_code=201)
def add(a: Assessment):
    init()
    v = evaluate(a)
    with conn() as c:
        c.execute("""INSERT OR REPLACE INTO assessments
                     (id,vendor,product,data_classes,training,retention_days,subprocessors,
                      evidence_expiry,dpa,region,exit_plan,human_review,criticality,
                      evidence_url,verdict,assessed_by,signoff_date,signoff_verdict)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                  (a.id, a.vendor, a.product, json.dumps(a.data_classes), a.training,
                   a.retention_days, a.subprocessors, a.evidence_expiry, a.dpa, a.region,
                   a.exit_plan, a.human_review, a.criticality, a.evidence_url, v["status"],
                   a.assessed_by, a.signoff_date, a.signoff_verdict))
    return {"stored": a.id, "verdict": v}


@app.get("/assessments")
def list_assessments():
    init()
    with conn() as c:
        rows = [dict(r) for r in c.execute("SELECT * FROM assessments ORDER BY vendor").fetchall()]
    for row in rows:
        row["data_classes"] = json.loads(row["data_classes"])
    return {"assessments": rows}


@app.get("/summary")
def summary():
    init()
    with conn() as c:
        rows = [dict(r) for r in c.execute("SELECT verdict, COUNT(*) AS n FROM assessments GROUP BY verdict").fetchall()]
    by = {r["verdict"]: r["n"] for r in rows}
    return {"total": sum(by.values()), "by_verdict": by, "llm_calls": 0}
