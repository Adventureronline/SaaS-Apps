"""SupplierPapers API v0.1.0 — mirrors supplier document compliance.
Zero AI calls. Secret-named fields and secret-shaped values rejected (422).
Unknown expiry/status never compliant; superseded/revoked never count."""
import re
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db

app = FastAPI(title="SupplierPapers API", version="0.1.0")

SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|access[_-]?token\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})", re.I)

TEMPLATES = {
    "manufacturing": ["insurance", "iso", "tax", "audit"],
    "software": ["insurance", "nda", "tax"],
    "logistics": ["insurance", "tax", "audit"],
    "healthcare": ["insurance", "iso", "nda", "audit"],
    "construction": ["insurance", "iso", "tax"],
    "services": ["insurance", "nda", "tax"],
    "default": ["insurance", "tax", "nda"],
}
TYPE_LABEL = {"insurance": "Insurance certificate", "iso": "ISO / quality certificate",
              "tax": "Tax document", "nda": "NDA", "audit": "Audit report",
              "other": "Other document", "unknown": "Unknown type"}


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "validation error"})


@app.on_event("startup")
def startup():
    db.init()


def no_secret(v: str) -> str:
    if SECRET_VALUE.search(v or ""):
        raise ValueError("secret-shaped value refused")
    return v


class SupplierIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    name: str = Field(min_length=1, max_length=300)
    category: str = ""
    contact: str = ""
    requiredTypes: Optional[list[Literal["insurance", "iso", "tax", "nda", "audit", "other"]]] = None
    sample: bool = False

    @field_validator("name", "category", "contact")
    @classmethod
    def check(cls, v: str) -> str:
        return no_secret(v)


class DocIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    supplierId: str = ""
    supplierName: str = Field(min_length=1, max_length=300)
    type: Literal["insurance", "iso", "tax", "nda", "audit", "other", "unknown"] = "unknown"
    issuer: str = ""
    reference: str = ""
    issuedAt: Optional[str] = None
    expiryAt: Optional[str] = None
    expiryState: Literal["dated", "none", "unknown"] = "unknown"
    status: Literal["active", "superseded", "expired", "revoked", "unknown"] = "unknown"
    sample: bool = False

    @field_validator("supplierName", "issuer", "reference")
    @classmethod
    def check(cls, v: str) -> str:
        return no_secret(v)


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    suppliers: list[SupplierIn] = Field(max_length=5000)
    documents: list[DocIn] = Field(max_length=20000)
    now: Optional[str] = None


def parse_dt(v):
    if not v:
        return None
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def template_for(category: str) -> list[str]:
    c = (category or "").lower()
    for k, v in TEMPLATES.items():
        if k != "default" and k in c:
            return list(v)
    if re.search(r"factory|industrial|hardware|component", c):
        return list(TEMPLATES["manufacturing"])
    if re.search(r"saas|it |tech|digital|cloud", c):
        return list(TEMPLATES["software"])
    if re.search(r"freight|transport|shipping|warehouse", c):
        return list(TEMPLATES["logistics"])
    if re.search(r"medical|pharma|clinic", c):
        return list(TEMPLATES["healthcare"])
    return list(TEMPLATES["default"])


def assess_requirement(doc_type: str, docs: list[DocIn], now: datetime) -> dict:
    current = [d for d in docs if d.type == doc_type and d.status in ("active", "unknown")]
    if not current:
        return {"type": doc_type, "state": "missing", "daysToExpiry": None}
    dated = sorted([d for d in current if d.expiryState == "dated" and parse_dt(d.expiryAt)],
                   key=lambda d: parse_dt(d.expiryAt), reverse=True)
    best = next((d for d in dated if d.status == "active"), dated[0] if dated else None)
    if best:
        days = (parse_dt(best.expiryAt).date() - now.date()).days
        if best.status == "unknown":
            state = "unknown"
        elif days < 0:
            state = "expired"
        elif days <= 30:
            state = "expiring"
        else:
            state = "ok"
        return {"type": doc_type, "state": state, "daysToExpiry": days}
    return {"type": doc_type, "state": "unknown", "daysToExpiry": None}


def compliance(sup: SupplierIn, documents: list[DocIn], now: datetime) -> dict:
    docs = [d for d in documents
            if (sup.id and d.supplierId == sup.id)
            or d.supplierName.strip().lower() == sup.name.strip().lower()]
    required = list(sup.requiredTypes) if sup.requiredTypes else template_for(sup.category)
    results = [assess_requirement(t, docs, now) for t in required]
    findings = []
    for r in results:
        label = TYPE_LABEL[r["type"]]
        if r["state"] == "missing":
            findings.append({"code": "missing", "severity": "high", "type": r["type"],
                             "label": f"Missing required {label} — no current document on file (superseded/revoked copies do not count)"})
        elif r["state"] == "expired":
            findings.append({"code": "expired", "severity": "critical", "type": r["type"],
                             "label": f"{label} EXPIRED {-r['daysToExpiry']}d ago — renew before ordering"})
        elif r["state"] == "expiring":
            findings.append({"code": "expiring", "severity": "medium", "type": r["type"],
                             "label": f"{label} expires in {r['daysToExpiry']}d (≤30d) — start renewal"})
        elif r["state"] == "unknown":
            findings.append({"code": "unknown", "severity": "high", "type": r["type"],
                             "label": f"{label} expiry/status unknown — never compliant until verified"})
    if not sup.contact.strip():
        findings.append({"code": "no-contact", "severity": "info",
                         "label": "No supplier contact — nobody to chase"})
    states = [r["state"] for r in results]
    category = ("expired" if "expired" in states else "missing" if "missing" in states
                else "unknown" if "unknown" in states else "expiring" if "expiring" in states
                else "complete")
    return {"supplier": sup.name, "category": category, "required": required,
            "results": results, "findings": findings}


@app.get("/health")
def health():
    return {"ok": True, "app": "supplierpapers", "version": "0.1.0"}


@app.post("/analyze")
def analyze(payload: AnalyzeIn):
    now = parse_dt(payload.now) or datetime.now(timezone.utc)
    suppliers = [s for s in payload.suppliers if not s.sample]
    documents = [d for d in payload.documents if not d.sample]
    results = [compliance(s, documents, now) for s in suppliers]
    counts = {c: sum(1 for r in results if r["category"] == c)
              for c in ["complete", "expiring", "expired", "missing", "unknown"]}
    try:
        db.log_analysis(len(suppliers), counts["expired"] + counts["missing"], counts["expiring"])
    except Exception:
        pass
    return {"total": len(suppliers), "counts": counts, "results": results}
