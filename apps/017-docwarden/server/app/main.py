"""DocWarden API — parity with the app's src/lib.ts rules.

Same approval gate (title, AI system, owner, approver != owner, valid
http(s) evidence link without embedded credentials, valid in-date
expiry), same gap/coverage engine, same audited framework labels.
A register and gap checklist — not legal advice.
"""
import re
from datetime import date
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from . import db

app = FastAPI(title="DocWarden API",
              description="AI compliance document register. Not legal advice.")

TYPES = ["AI Policy", "DPIA", "Model Card", "Risk Assessment",
         "Data Processing Record", "Incident Plan", "Transparency Notice",
         "Human Oversight Plan"]
REQUIRED = ["Model Card", "DPIA", "Risk Assessment", "Transparency Notice",
            "Human Oversight Plan"]
FRAMEWORKS = {
    "EU AI Act": [
        "Art. 6 — Risk classification (high-risk determination)",
        "Art. 9 — Risk management system",
        "Art. 10 — Data and data governance",
        "Art. 11 — Technical documentation",
        "Art. 12 — Record-keeping (automatic logs)",
        "Art. 13 — Transparency & instructions for deployers",
        "Art. 14 — Human oversight",
        "Art. 15 — Accuracy, robustness & cybersecurity",
        "Art. 26 — Deployer obligations",
        "Art. 27 — Fundamental rights impact assessment (where applicable)",
        "Art. 50 — Transparency to users (AI disclosure)",
        "Art. 72/73 — Post-market monitoring & serious-incident reporting"],
    "GDPR": [
        "Art. 5 — Processing principles & accountability",
        "Art. 6 — Lawful basis for processing",
        "Art. 25 — Data protection by design & default",
        "Art. 30 — Records of processing activities",
        "Art. 32 — Security of processing",
        "Art. 35 — Data protection impact assessment (DPIA)",
        "Art. 36 — Prior consultation (where required)"],
    "NIST AI RMF": [
        "GOVERN 1–6 — Policies, accountability & culture",
        "MAP 1–5 — Context, categorisation & impacts",
        "MEASURE 1–4 — Methods, evaluation & tracking",
        "MANAGE 1–4 — Prioritised response, monitoring & incidents"],
    "ISO 42001": [
        "Clause 5.2 / A.2 — AI policy",
        "Clause 6.1.2 — AI risk assessment",
        "Clause 6.1.4 / A.5 — AI system impact assessment",
        "A.6 — AI system life cycle",
        "A.7 — Data for AI systems",
        "A.8 — Information for interested parties",
        "A.9 — Use of AI systems",
        "A.10 — Third-party & customer relationships",
        "Clause 9 — Monitoring, measurement & review",
        "Clause 10 — Continual improvement"],
    "Internal": ["Owner assigned", "Approved", "Evidence linked",
                 "Review date set"],
}
FRAMEWORK_NOTES = {
    "EU AI Act": "Regulation (EU) 2024/1689. Arts. 9–15 are the high-risk "
                 "requirements; applicability depends on classification "
                 "(Art. 6) and role (provider vs deployer). A DPIA is a "
                 "GDPR duty, not an AI Act article.",
    "GDPR": "Regulation (EU) 2016/679. Art. 35 DPIAs are required only "
            "where processing is likely to result in high risk.",
    "NIST AI RMF": "NIST AI 100-1, AI RMF 1.0 — voluntary: 4 functions, "
                   "19 categories, 72 subcategories.",
    "ISO 42001": "ISO/IEC 42001:2023. Annex A (A.2–A.10) is a reference "
                 "set applied via risk assessment / Statement of "
                 "Applicability — not a mandatory checklist.",
    "Internal": "Your own register hygiene checks. No external authority.",
}
CONTROL_ALIASES = {
    "risk classification": "Art. 6 — Risk classification (high-risk determination)",
    "technical documentation": "Art. 11 — Technical documentation",
    "record-keeping / logs": "Art. 12 — Record-keeping (automatic logs)",
    "record-keeping": "Art. 12 — Record-keeping (automatic logs)",
    "transparency to users": "Art. 50 — Transparency to users (AI disclosure)",
    "human oversight": "Art. 14 — Human oversight",
    "accuracy & robustness": "Art. 15 — Accuracy, robustness & cybersecurity",
    "data governance": "Art. 10 — Data and data governance",
    "govern": "GOVERN 1–6 — Policies, accountability & culture",
    "map": "MAP 1–5 — Context, categorisation & impacts",
    "measure": "MEASURE 1–4 — Methods, evaluation & tracking",
    "manage": "MANAGE 1–4 — Prioritised response, monitoring & incidents",
    "ai policy": "Clause 5.2 / A.2 — AI policy",
    "ai management system": "Clause 9 — Monitoring, measurement & review",
    "risk & impact assessment": "Clause 6.1.4 / A.5 — AI system impact assessment",
    "lifecycle controls": "A.6 — AI system life cycle",
    "monitoring & review": "Clause 9 — Monitoring, measurement & review",
}
TYPE_ALIASES = {
    "policy": "AI Policy", "ai policy": "AI Policy", "dpia": "DPIA",
    "data protection impact assessment": "DPIA",
    "privacy impact assessment": "DPIA", "model card": "Model Card",
    "risk assessment": "Risk Assessment",
    "ai risk assessment": "Risk Assessment",
    "data processing record": "Data Processing Record",
    "record of processing": "Data Processing Record",
    "records of processing": "Data Processing Record",
    "ropa": "Data Processing Record", "incident plan": "Incident Plan",
    "incident response plan": "Incident Plan",
    "transparency notice": "Transparency Notice",
    "user transparency notice": "Transparency Notice",
    "human oversight plan": "Human Oversight Plan",
    "human oversight": "Human Oversight Plan",
    "oversight plan": "Human Oversight Plan",
}
APPROVED_WORDS = {"approved", "signed off", "signed-off", "authorised",
                  "authorized", "approval granted"}


def norm(s):
    return re.sub(r"\s+", " ", str(s or "").strip().lower())


def canonical_type(name):
    n = norm(name)
    if not n:
        return "AI Policy"
    return next((t for t in TYPES if norm(t) == n),
                TYPE_ALIASES.get(n, str(name).strip()))


def canonical_framework(name):
    n = norm(name)
    if not n:
        return "EU AI Act"
    if "gdpr" in n or "general data protection" in n:
        return "GDPR"
    if "nist" in n:
        return "NIST AI RMF"
    if "42001" in n or n.startswith("iso"):
        return "ISO 42001"
    if "internal" in n:
        return "Internal"
    if "ai act" in n or n == "eu":
        return "EU AI Act"
    return str(name).strip()


def canonical_control(framework, control):
    c = str(control or "").strip()
    if not c:
        return c
    lst = FRAMEWORKS.get(framework, [])
    exact = next((x for x in lst if norm(x) == norm(c)), None)
    if exact:
        return exact
    alias = CONTROL_ALIASES.get(norm(c))
    if alias and alias in lst:
        return alias
    by_ref = next((x for x in lst if norm(x).startswith(norm(c) + " ")), None)
    return by_ref or c


def parse_date(s):
    """Strict YYYY-MM-DD real calendar date, else None (never far-future)."""
    m = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", str(s or "").strip())
    if not m:
        return None
    try:
        return date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None


def normalize_expiry(raw):
    """ISO passes; unambiguous variants convert; ambiguous -> ''."""
    v = str(raw or "").strip()
    if not v:
        return ""
    if parse_date(v):
        return v

    def iso(y, mo, d):
        dt = parse_date(f"{y:04d}-{mo:02d}-{d:02d}")
        return dt.isoformat() if dt else ""

    m = re.fullmatch(r"(\d{4})/(\d{1,2})/(\d{1,2})", v)
    if m:
        return iso(int(m[1]), int(m[2]), int(m[3]))
    m = re.fullmatch(r"(\d{1,2})[- ](jan|feb|mar|apr|may|jun|jul|aug|sep|"
                     r"oct|nov|dec)[a-z]*[- ](\d{4})", v, re.I)
    if m:
        months = "janfebmaraprmayjunjulaugsepoctnovdec"
        return iso(int(m[3]), months.index(m[2].lower()) // 3 + 1, int(m[1]))
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", v)
    if m:
        a, b = int(m[1]), int(m[2])
        if a > 12 and b <= 12:
            return iso(int(m[3]), b, a)
        if b > 12 and a <= 12:
            return iso(int(m[3]), a, b)
    return ""


def days_to(s, today=None):
    dt = parse_date(s)
    return None if dt is None else (dt - (today or date.today())).days


def evidence_check(raw):
    """(ok, reason, warning) — form only, the link is not fetched."""
    s = str(raw or "").strip()
    if not s:
        return False, "an evidence link", None
    if re.search(r"\s", s):
        return False, "an evidence link without spaces", None
    u = urlparse(s)
    if u.scheme not in ("http", "https"):
        return False, "an http(s) evidence link (other schemes are not accepted)", None
    if not u.hostname:
        return False, "an evidence link with a host name", None
    if u.username or u.password:
        return False, "an evidence link without embedded credentials (user:password@…)", None
    host = u.hostname.lower()
    if host in ("example.com", "example.org", "example.net") or \
            host.endswith(".example.com") or \
            re.search(r"\.(invalid|test|example)$", host):
        return True, None, "placeholder/reserved domain — replace with the real document link"
    if host in ("localhost", "127.0.0.1", "::1"):
        return True, None, "localhost link — only reachable on this device"
    if u.scheme == "http":
        return True, None, "plain http link — prefer https for evidence"
    return True, None, None


def approval_blockers(d, today=None):
    out = []
    if not str(d.get("title", "")).strip():
        out.append("a title")
    if not str(d.get("system", "")).strip():
        out.append("an AI system")
    if not str(d.get("owner", "")).strip():
        out.append("a named owner")
    if not str(d.get("approver", "")).strip():
        out.append("a named approver")
    elif str(d.get("owner", "")).strip() and \
            norm(d["owner"]) == norm(d["approver"]):
        out.append("an approver different from the owner (no self-approval)")
    ok, reason, _ = evidence_check(d.get("evidence", ""))
    if not ok:
        out.append(reason)
    expiry = str(d.get("expiry", "") or "").strip()
    if not expiry:
        out.append("an expiry / review date")
    elif parse_date(expiry) is None:
        out.append("a valid expiry date (YYYY-MM-DD)")
    elif days_to(expiry, today) < 0:
        out.append("an in-date expiry (this document is expired — review it first)")
    return out


def can_approve(d, today=None):
    return not approval_blockers(d, today)


def doc_key(d):
    return "|".join([norm(d.get("title")), norm(canonical_type(d.get("type"))),
                     norm(d.get("system"))])


class Doc(BaseModel):
    title: str
    type: str = "AI Policy"
    system: str = ""
    owner: str = ""
    approver: str = ""
    status: str = "draft"
    framework: str = "EU AI Act"
    control: str = ""
    evidence: str = ""
    expiry: str = ""


@app.get("/health")
def health():
    return {"status": "ok", "service": "docwarden"}


@app.post("/documents", status_code=201)
def create(d: Doc):
    if not d.title.strip():
        raise HTTPException(422, "title required")
    raw_expiry = d.expiry.strip()
    expiry = normalize_expiry(raw_expiry)
    if raw_expiry and not expiry:
        raise HTTPException(
            422, "expiry must be a real, unambiguous date "
                 "(YYYY-MM-DD preferred; 05/06/2027 is ambiguous)")
    framework = canonical_framework(d.framework)
    doc = {
        "title": d.title.strip(), "type": canonical_type(d.type),
        "system": d.system.strip(), "owner": d.owner.strip(),
        "approver": d.approver.strip(),
        "status": "approved" if norm(d.status) in APPROVED_WORDS else "draft",
        "framework": framework,
        "control": canonical_control(framework, d.control),
        "evidence": d.evidence.strip(), "expiry": expiry,
    }
    if any(doc_key(x) == doc_key(doc) for x in db.all_docs()):
        raise HTTPException(409, "already registered: same title, type and "
                                 "AI system")
    # Approved-but-incomplete is downgraded to draft, never trusted —
    # the same gate the app applies to CSV/JSON imports.
    if doc["status"] == "approved" and not can_approve(doc):
        doc["status"] = "draft"
    return db.add(doc)


@app.get("/documents")
def list_docs():
    return db.all_docs()


@app.post("/documents/{did}/approve")
def approve(did: str):
    d = db.get(did)
    if not d:
        raise HTTPException(404, "document not found")
    blockers = approval_blockers(d)
    if blockers:
        raise HTTPException(409, "cannot approve — missing "
                                 + ", ".join(blockers))
    d["status"] = "approved"
    return db.update(d)


@app.get("/frameworks")
def frameworks():
    return FRAMEWORKS


@app.get("/frameworks/notes")
def framework_notes():
    return FRAMEWORK_NOTES


@app.get("/gaps")
def gaps():
    docs = db.all_docs()
    out = []

    def add(kind, severity, detail):
        out.append({"kind": kind, "severity": severity, "detail": detail})

    for d in docs:
        expiry = str(d.get("expiry", "") or "").strip()
        n = days_to(expiry)
        if not expiry:
            add("No expiry date", "medium",
                f"{d['title']} has no expiry / review date")
        elif n is None:
            add("Invalid expiry date", "high",
                f"{d['title']} has an unreadable expiry \"{expiry}\"")
        elif n < 0:
            add("Expired document", "high",
                f"{d['title']} ({d.get('system') or 'no system'}) expired "
                f"{-n}d ago — review and re-approve")
        elif n <= 30:
            add("Expiring ≤30d", "medium",
                f"{d['title']} expires in {n}d ({expiry})")
        elif n > 1826:
            add("Review date unusually far", "low",
                f"{d['title']} is not due for review until {expiry} ({n}d)")
        if d.get("status") != "approved":
            add("Not approved", "medium",
                f"{d['title']} is {d.get('status') or 'draft'}")
        else:
            b = [x for x in approval_blockers(d)
                 if not x.startswith("an in-date expiry")]
            if b:
                add("Approved but incomplete", "high",
                    f"{d['title']} is marked approved but is missing "
                    + ", ".join(b))
        if not str(d.get("owner", "")).strip():
            add("No owner", "high", f"{d['title']} has no owner")
        if not str(d.get("approver", "")).strip():
            add("No approver", "medium", f"{d['title']} has no approver named")
        ok, reason, warning = evidence_check(d.get("evidence", ""))
        if not str(d.get("evidence", "")).strip():
            add("No evidence link", "medium",
                f"{d['title']} has no evidence/document link")
        elif not ok:
            add("Evidence link invalid", "medium",
                f"{d['title']} needs {reason}")
        elif warning:
            add("Evidence link warning", "low", f"{d['title']}: {warning}")

    systems = {}
    for d in docs:
        v = str(d.get("system", "")).strip()
        if v and norm(v) not in systems:
            systems[norm(v)] = v
    have = 0
    for key, name in systems.items():
        for t in REQUIRED:
            if any(norm(x.get("system")) == key
                   and canonical_type(x.get("type")) == t
                   and x.get("status") == "approved"
                   and can_approve(x) for x in docs):
                have += 1
            else:
                add("Missing required document", "high",
                    f"{name}: no approved, in-date {t}")
    total = len(systems) * len(REQUIRED)
    order = {"high": 0, "medium": 1, "low": 2}
    out.sort(key=lambda f: order[f["severity"]])
    return {"count": len(out),
            "high": sum(1 for f in out if f["severity"] == "high"),
            "coverage_pct": round(have / total * 100) if total else 0,
            "have": have, "total": total, "gaps": out}
