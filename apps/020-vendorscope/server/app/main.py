"""VendorScope API v0.2.0 — scoring and live-signal logic mirror src/lib.ts.

Unknown is never missing: NXDOMAIN / non-zero DNS Status / failed fetch /
CORS-style blocks are `unknown` and never deduct. Only a successful answer
proving absence (DNS Status 0 with no record, security.txt HTTP 404, empty
CT log) counts as genuinely missing.
"""
import re
import uuid
from datetime import date, datetime, timezone

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from . import db

VERSION = "0.2.0"
app = FastAPI(title="VendorScope API", version=VERSION)
db.init()


class Evidence(BaseModel):
    type: str
    expiry: str = ""


class Questionnaire(BaseModel):
    total: int = 0
    answered: int = 0
    status: str = "unknown"


class Incident(BaseModel):
    id: str = ""
    date: str = ""
    title: str
    severity: str = "medium"
    status: str = "open"
    notes: str | None = None
    url: str | None = None


class VendorIn(BaseModel):
    name: str
    domain: str = ""
    website: str = ""
    category: str = "SaaS"
    owner: str = ""
    criticality: str = "unknown"
    dataAccess: str = ""
    contractEnd: str = ""
    reviewDue: str = ""
    evidence: list[Evidence] = []
    subprocessors: list[str] = []
    questionnaire: Questionnaire = Field(default_factory=Questionnaire)
    dmarc: str | None = None
    spf: bool | None = None
    checkedAt: str | None = None
    signals: dict | None = None
    incidents: list[Incident] = []
    sample: bool | None = None


DOMAIN_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]+)$")
SENSITIVE = re.compile(
    r"payment|card|pii|personal|customer|source code|health|medical|financial|bank|credential|password|production|employee|identity",
    re.I,
)


def validate_domain(raw: str) -> str | None:
    """Bare domain only: no scheme/path/port/credentials. IDN -> punycode."""
    d = (raw or "").strip().lower().rstrip(".")
    if not d or re.search(r"[\s/:@?#\[\]\\_!*'();&=+$,<>\"]", d):
        return None
    try:
        d = d.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return None
    return d if DOMAIN_RE.fullmatch(d) else None


def sanitize_url(u: str | None) -> str:
    if not u:
        return ""
    return u.strip() if re.match(r"https?://[^\s]+$", u.strip(), re.I) else ""


def days(d: str | None):
    try:
        return (date.fromisoformat((d or "")[:10]) - date.today()).days
    except ValueError:
        return None


def score(v: dict) -> dict:
    s = 100
    reasons: list[str] = []
    unknowns: list[str] = []
    open_gap = False

    def deduct(n: int, why: str):
        nonlocal s, open_gap
        s -= n
        reasons.append(f"{why} -{n}")
        open_gap = True

    for e in v.get("evidence") or []:
        d = days(e.get("expiry"))
        if d is None:
            unknowns.append(f"{e.get('type') or 'evidence'} expiry date unknown")
        elif d < 0:
            deduct(20, f"{e['type']} expired {-d}d ago")
        elif d <= 30:
            deduct(8, f"{e['type']} expires in {d}d")
    if not v.get("evidence"):
        deduct(25, "No security evidence on file")

    rd = days(v.get("reviewDue"))
    if rd is None:
        unknowns.append("review due date unknown")
    elif rd < 0:
        deduct(15, f"Review overdue {-rd}d")
    elif rd <= 30:
        deduct(5, f"Review due in {rd}d")

    q = v.get("questionnaire") or {}
    if q.get("total", 0) > 0:
        pct = min(1.0, max(0.0, q.get("answered", 0) / q["total"]))
        if pct < 1:
            deduct(round((1 - pct) * 20), f"Questionnaire {q.get('answered', 0)}/{q['total']}")
    elif q.get("status") == "not-sent":
        deduct(10, "Questionnaire not sent")
    else:
        unknowns.append("questionnaire status unknown")

    dm = v.get("dmarc")
    if not dm or dm == "unknown":
        unknowns.append("DMARC unknown (not checked or lookup failed)")
    elif dm == "missing":
        deduct(12, "DMARC missing (live check)")
    elif dm == "none":
        deduct(6, "DMARC p=none, not enforced")
    elif dm == "quarantine":
        deduct(2, "DMARC quarantine")

    if v.get("spf") is False:
        deduct(6, "SPF missing (live check)")
    elif v.get("spf") is not True:
        unknowns.append("SPF unknown (not checked or lookup failed)")

    sig = v.get("signals")
    if not sig:
        unknowns.append("RDAP / certificate / security.txt not checked yet")
    else:
        rdap = sig.get("rdap") or {}
        if rdap.get("status") == "unknown":
            unknowns.append("domain registration (RDAP) unknown")
        else:
            if rdap.get("ageDays") is not None and rdap["ageDays"] < 90:
                deduct(6, f"Domain registered only {rdap['ageDays']}d ago")
            d = days(rdap.get("expires"))
            if d is not None and d < 0:
                deduct(10, "Domain registration expired")
            elif d is not None and d <= 30:
                deduct(6, f"Domain registration expires in {d}d")
        cert = sig.get("cert") or {}
        if cert.get("status") == "unknown":
            unknowns.append("certificate expiry unknown")
        elif cert.get("status") == "missing":
            deduct(4, "No certificate found in CT log")
        else:
            d = days(cert.get("expires"))
            if d is not None and d < 0:
                deduct(8, "Latest CT certificate expired")
            elif d is not None and d <= 30:
                deduct(4, f"Certificate expires in {d}d")
        sec = sig.get("securityTxt") or {}
        if sec.get("status") == "unknown":
            unknowns.append("security.txt unknown (fetch blocked or failed)")
        elif sec.get("status") == "missing":
            deduct(3, "security.txt missing")
        else:
            d = days(sec.get("expires"))
            if d is not None and d < 0:
                deduct(3, "security.txt Expires date has passed")

    if not v.get("owner"):
        deduct(8, "No internal owner")
    if len(v.get("subprocessors") or []) > 10:
        deduct(5, f"{len(v['subprocessors'])} subprocessors")

    cd = days(v.get("contractEnd"))
    if cd is None:
        unknowns.append("contract end date unknown")
    elif cd < 0:
        deduct(10, f"Contract ended {-cd}d ago, still in register")
    elif cd <= 30:
        deduct(4, f"Contract ends in {cd}d")

    if not v.get("criticality") or v.get("criticality") == "unknown":
        unknowns.append("criticality unknown")
    if not v.get("dataAccess"):
        unknowns.append("data access unknown")
    if open_gap and v.get("criticality") in ("critical", "high") and SENSITIVE.search(v.get("dataAccess") or ""):
        s -= 5
        reasons.append(f"High exposure ({v['criticality']} + {v['dataAccess']}) with open gaps -5")

    pen = 0
    for i in v.get("incidents") or []:
        if days(i.get("date")) is None:
            unknowns.append(f"incident \"{i.get('title')}\" date unknown")
        if i.get("status") == "open":
            pen += {"critical": 8, "high": 5, "medium": 2}.get(i.get("severity"), 0)
    if pen:
        pen = min(15, pen)
        s -= pen
        reasons.append(f"Open incidents -{pen}")

    s = max(0, min(100, s))
    band = "Trusted" if s >= 80 else "Watch" if s >= 60 else "At risk" if s >= 40 else "Critical"
    return {"score": s, "band": band, "reasons": reasons, "unknowns": unknowns}


# ---------- Live signals (pure parsers, mirrored from lib.ts) ----------

def parse_dmarc(txt: list[str]) -> str:
    rec = next((t for t in txt if "V=DMARC1" in t.upper()), "")
    m = re.search(r"p\s*=\s*(none|quarantine|reject)", rec, re.I)
    return m.group(1).lower() if m else "missing"


def interpret_doh(j, kind: str) -> dict:
    """Status 3 NXDOMAIN / any non-zero = unknown. Status 0 + no record = missing."""
    status = j.get("Status") if isinstance(j, dict) else None
    if status != 0:
        detail = ("NXDOMAIN — domain does not resolve, result unknown" if status == 3
                  else f"DNS status {status if status is not None else 'unreadable'} — result unknown")
        return {"status": "unknown", "value": "unknown" if kind == "dmarc" else None, "detail": detail}
    txt = [str(a.get("data", "")).strip('"').replace('" "', "") for a in j.get("Answer", [])]
    if kind == "dmarc":
        v = parse_dmarc(txt)
        return {"status": "missing" if v == "missing" else "present", "value": v,
                "detail": "no DMARC record (DNS answered, none present)" if v == "missing" else f"DMARC p={v}"}
    present = any("v=spf1" in t.lower() for t in txt)
    return {"status": "present" if present else "missing", "value": present,
            "detail": "SPF record present" if present else "no SPF record (DNS answered, none present)"}


def parse_rdap(j, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    events = (j or {}).get("events") or []
    reg = next((e.get("eventDate") for e in events if e.get("eventAction") == "registration"), None)
    exp = next((e.get("eventDate") for e in events if e.get("eventAction") == "expiration"), None)
    if not reg and not exp:
        return {"status": "unknown", "detail": "RDAP answered without registration/expiration dates"}
    age = None
    if reg:
        try:
            age = (now - datetime.fromisoformat(reg.replace("Z", "+00:00"))).days
        except ValueError:
            age = None
    return {"status": "present",
            "detail": f"registered {(reg or '?')[:10]}{f' ({age}d old)' if age is not None else ''}, expires {(exp or '?')[:10]}",
            "registered": reg, "expires": exp, "ageDays": age}


def parse_certspotter(data) -> dict:
    if not isinstance(data, list):
        return {"status": "unknown", "detail": "CT log response unreadable"}
    if not data:
        return {"status": "missing", "detail": "no certificate for this domain in the CT log"}
    dated = sorted((c for c in data if c.get("not_after")), key=lambda c: str(c["not_after"]), reverse=True)
    if not dated:
        return {"status": "unknown", "detail": "CT entries had no expiry dates"}
    latest = dated[0]
    issuer = (latest.get("issuer") or {}).get("name")
    return {"status": "present",
            "detail": f"latest certificate expires {str(latest['not_after'])[:10]}{f' ({issuer})' if issuer else ''}",
            "expires": str(latest["not_after"])}


def parse_security_txt(text: str) -> dict:
    contact = re.search(r"^contact\s*:", text, re.I | re.M)
    m = re.search(r"^expires\s*:\s*(\S+)", text, re.I | re.M)
    if not contact and not m:
        return {"status": "unknown", "detail": "response had no security.txt Contact/Expires fields (may be a fallback page)"}
    exp = m.group(1) if m else None
    return {"status": "present",
            "detail": f"security.txt present{', Expires ' + exp[:10] if exp else ', no Expires field'}",
            "expires": exp}


async def live_signals(domain: str, client: httpx.AsyncClient) -> dict:
    checked_at = datetime.now(timezone.utc).isoformat()

    def unknown(source: str, detail: str) -> dict:
        return {"status": "unknown", "detail": detail, "source": source, "checkedAt": checked_at}

    async def doh(name: str, kind: str) -> dict:
        source = "Cloudflare DNS-over-HTTPS"
        try:
            r = await client.get("https://cloudflare-dns.com/dns-query",
                                 params={"name": name, "type": "TXT"},
                                 headers={"accept": "application/dns-json"})
            if r.status_code != 200:
                return unknown(source, f"DoH HTTP {r.status_code} — result unknown")
            res = interpret_doh(r.json(), kind)
            return {"status": res["status"], "detail": res["detail"], "source": source, "checkedAt": checked_at}
        except Exception as e:  # network failure = unknown, never missing
            return unknown(source, f"lookup failed ({e.__class__.__name__}) — result unknown")

    async def rdap() -> dict:
        source = "rdap.org (RDAP bootstrap)"
        try:
            r = await client.get(f"https://rdap.org/domain/{domain}",
                                 headers={"accept": "application/rdap+json"}, follow_redirects=True)
            if r.status_code == 404:
                return unknown(source, "RDAP returned not-found (unregistered, or no RDAP service for this TLD) — unknown")
            if r.status_code != 200:
                return unknown(source, f"RDAP HTTP {r.status_code} — result unknown")
            return {**parse_rdap(r.json()), "source": source, "checkedAt": checked_at}
        except Exception as e:
            return unknown(source, f"RDAP fetch failed ({e.__class__.__name__}) — result unknown")

    async def cert() -> dict:
        source = "CertSpotter CT log"
        try:
            r = await client.get("https://api.certspotter.com/v1/issuances",
                                 params={"domain": domain, "include_subdomains": "false",
                                         "expand": ["dns_names", "issuer"]})
            if r.status_code != 200:
                return unknown(source, f"CT log HTTP {r.status_code} — result unknown")
            return {**parse_certspotter(r.json()), "source": source, "checkedAt": checked_at}
        except Exception as e:
            return unknown(source, f"CT log fetch failed ({e.__class__.__name__}) — result unknown")

    async def security_txt() -> dict:
        source = f"https://{domain}/.well-known/security.txt"
        try:
            r = await client.get(source, follow_redirects=True)
            if r.status_code in (404, 410):
                return {"status": "missing", "detail": f"HTTP {r.status_code} — no security.txt",
                        "source": source, "checkedAt": checked_at}
            if r.status_code != 200:
                return unknown(source, f"HTTP {r.status_code} — result unknown")
            return {**parse_security_txt(r.text), "source": source, "checkedAt": checked_at}
        except Exception as e:
            return unknown(source, f"fetch blocked/failed ({e.__class__.__name__}) — result unknown, not missing")

    import asyncio
    dmarc_sig, spf_sig, rdap_sig, cert_sig, sec_sig = await asyncio.gather(
        doh("_dmarc." + domain, "dmarc"), doh(domain, "spf"), rdap(), cert(), security_txt())
    m = re.search(r"p=(\w+)", dmarc_sig["detail"])
    dmarc = "unknown" if dmarc_sig["status"] == "unknown" else "missing" if dmarc_sig["status"] == "missing" else (m.group(1) if m else "unknown")
    spf = None if spf_sig["status"] == "unknown" else spf_sig["status"] == "present"
    return {"domain": domain, "dmarc": dmarc, "spf": spf, "checkedAt": checked_at,
            "signals": {"dmarc": dmarc_sig, "spf": spf_sig, "rdap": rdap_sig, "cert": cert_sig, "securityTxt": sec_sig}}


# ---------- API ----------

def clean(v: VendorIn) -> dict:
    d = v.model_dump()
    domain = validate_domain(d["domain"]) if d["domain"] else ""
    if d["domain"] and not domain:
        raise HTTPException(422, "invalid domain (bare domain only, no scheme/path)")
    d["domain"] = domain or ""
    d["website"] = sanitize_url(d.get("website"))
    for inc in d.get("incidents") or []:
        inc["url"] = sanitize_url(inc.get("url")) or None
        inc["id"] = inc.get("id") or uuid.uuid4().hex[:10]
    if d.get("criticality") not in ("critical", "high", "medium", "low", "unknown"):
        d["criticality"] = "unknown"
    return d


@app.get("/health")
def health():
    return {"ok": True, "app": "VendorScope", "version": VERSION}


@app.post("/vendors", status_code=201)
def create(v: VendorIn):
    """Create, or upsert by domain identity if that vendor already exists."""
    d = clean(v)
    if d["domain"]:
        for existing in db.allv():
            if existing.get("domain") == d["domain"]:
                d["id"] = existing["id"]
                d["signals"] = d.get("signals") or existing.get("signals")
                if not d.get("incidents"):
                    d["incidents"] = existing.get("incidents") or []
                db.put(d)
                return {**d, **score(d)}
    d["id"] = uuid.uuid4().hex[:10]
    db.put(d)
    return {**d, **score(d)}


@app.get("/vendors")
def listv():
    return [{**v, **score(v)} for v in db.allv()]


@app.get("/vendors/{vid}")
def getv(vid: str):
    for v in db.allv():
        if v["id"] == vid:
            return {**v, **score(v)}
    raise HTTPException(404, "vendor not found")


@app.put("/vendors/{vid}")
def update(vid: str, v: VendorIn):
    """Edit-in-place: replace every scored field of an existing vendor."""
    existing = next((x for x in db.allv() if x["id"] == vid), None)
    if not existing:
        raise HTTPException(404, "vendor not found")
    d = clean(v)
    d["id"] = vid
    d["signals"] = d.get("signals") or existing.get("signals")
    db.put(d)
    return {**d, **score(d)}


@app.delete("/vendors/{vid}")
def delv(vid: str):
    if not db.delete(vid):
        raise HTTPException(404, "vendor not found")
    return {"deleted": vid}


@app.get("/reviews/due")
def due():
    return sorted([{**v, **score(v)} for v in db.allv()], key=lambda x: x.get("reviewDue") or "9999")


@app.post("/vendors/{vid}/live-check")
async def live(vid: str):
    v = next((x for x in db.allv() if x["id"] == vid), None)
    if not v:
        raise HTTPException(404, "vendor not found")
    domain = validate_domain(v.get("domain") or "")
    if not domain:
        raise HTTPException(422, "vendor has no valid domain to check")
    async with httpx.AsyncClient(timeout=10) as client:
        result = await live_signals(domain, client)
    v.update({k: result[k] for k in ("domain", "dmarc", "spf", "checkedAt", "signals")})
    db.put(v)
    return {**v, **score(v)}
