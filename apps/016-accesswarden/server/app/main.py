import re
from collections import Counter
from datetime import date, timedelta

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, field_validator

from . import db

VERSION = "0.3.0"
app = FastAPI(title="AccessWarden API", version=VERSION)

EMPLOYMENTS = {"active", "leaver", "deactivated", "invited", "revoked", "unknown"}
REVIEWS = {"approved", "revoke", "pending"}


def _date_or_empty(v: str) -> str:
    v = (v or "").strip()
    if not v:
        return ""
    try:
        return date.fromisoformat(v[:10]).isoformat()
    except ValueError:
        raise ValueError("must be YYYY-MM-DD or empty")


class Grant(BaseModel):
    app: str
    email: str
    name: str = ""
    role: str = ""  # '' = unknown (export had no role column)
    # Tri-state: None = unknown. A missing MFA column is never a false
    # "No MFA" finding (mirrors src/lib.ts).
    admin: bool | None = None
    mfa: bool | None = None
    external: bool | None = None
    employment: str = "unknown"
    last_login: str = ""
    last_login_known: bool = True
    review: str = "pending"
    sample: bool = False
    source: str = ""
    imported_at: str = ""
    exception_reason: str = ""
    exception_until: str = ""
    leaver_match: str = ""
    termination_date: str = ""

    @field_validator("app", "email")
    @classmethod
    def non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("must not be empty")
        return v

    @field_validator("employment")
    @classmethod
    def valid_employment(cls, v: str) -> str:
        if v not in EMPLOYMENTS:
            raise ValueError(f"employment must be one of {sorted(EMPLOYMENTS)}")
        return v

    @field_validator("review")
    @classmethod
    def valid_review(cls, v: str) -> str:
        if v not in REVIEWS:
            raise ValueError(f"review must be one of {sorted(REVIEWS)}")
        return v

    @field_validator("leaver_match")
    @classmethod
    def valid_leaver_match(cls, v: str) -> str:
        if v not in ("", "email", "name"):
            raise ValueError("leaver_match must be '', 'email' or 'name'")
        return v

    @field_validator("last_login", "imported_at", "exception_until", "termination_date")
    @classmethod
    def valid_dates(cls, v: str) -> str:
        return _date_or_empty(v)


class Leaver(BaseModel):
    email: str = ""
    name: str = ""
    termination_date: str = ""
    source: str = ""
    imported_at: str = ""

    @field_validator("termination_date", "imported_at")
    @classmethod
    def valid_dates(cls, v: str) -> str:
        return _date_or_empty(v)


class Decision(BaseModel):
    review: str


@app.get("/health")
def health():
    return {"status": "ok", "service": "accesswarden", "version": VERSION}


@app.post("/grants", status_code=201)
def create(g: Grant):
    """Upsert by app + identity (like the app's CSV merge): re-posting a
    fresher export updates the grant, keeps review/exception, unknown
    fields never erase known evidence, first real grant clears SAMPLE."""
    return db.add(g.model_dump())


@app.get("/grants")
def list_grants():
    return db.all_grants()


@app.post("/leavers", status_code=201)
def create_leavers(leavers: list[Leaver]):
    """HR leaver list cross-match: email primary, exact full name lower
    confidence. Future termination = upcoming, not flagged yet."""
    rows = [l.model_dump() for l in leavers if l.email.strip() or l.name.strip()]
    if not rows:
        raise HTTPException(422, "leavers need an email or a name")
    return db.add_leavers(rows)


@app.get("/leavers")
def list_leavers():
    return db.all_leavers()


@app.post("/grants/{gid}/review")
def review(gid: str, d: Decision):
    if d.review not in REVIEWS:
        raise HTTPException(422, "bad decision")
    if not db.decide(gid, d.review):
        raise HTTPException(404, "grant not found")
    return {"id": gid, "review": d.review}


def _norm_name(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _exception_state(x: dict, today: date) -> str:
    raw = (x.get("exception_until") or "").strip()
    if not raw and not (x.get("exception_reason") or "").strip():
        return "none"
    try:
        until = date.fromisoformat(raw[:10])
    except ValueError:
        return "invalid"  # unreadable expiry never suppresses
    return "active" if until >= today else "expired"


@app.get("/findings")
def findings():
    """Mirror of auditFindings() in src/lib.ts: unknown never flagged,
    leaver gets only the leaver finding, exceptions suppress into a
    separate list until expiry, sample counted separately."""
    active, suppressed = [], []
    grants = db.all_grants()
    today = date.today()

    def push(x, f):
        if x.get("sample"):
            f["sample"] = True
        state = _exception_state(x, today)
        if state == "active":
            f["detail"] += f' [accepted risk until {x["exception_until"]}]'
            suppressed.append(f)
        else:
            if state == "expired":
                f["detail"] += f' [exception expired {x["exception_until"]} — finding is back]'
            active.append(f)

    for x in grants:
        emp = x["employment"]
        if emp == "revoked":
            continue  # inverse: revoked access is not flagged
        if emp == "leaver":
            name_match = x.get("leaver_match") == "name"
            push(x, {"kind": "Leaver still has access",
                     "severity": "medium" if name_match else "high",
                     "detail": f'{x["email"]} left' + (f' ({x["termination_date"]})' if x.get("termination_date") else "")
                     + f' but still in {x["app"]} ({x["role"] or "role unknown"}) — revoke today'
                     + (" [matched by name only — lower confidence, verify identity first]" if name_match else "")})
            continue  # primary only: no MFA/dormant/external pile-up
        if emp == "deactivated":
            push(x, {"kind": "Deactivated/suspended account", "severity": "low",
                     "detail": f'{x["email"]} is deactivated/suspended in {x["app"]} — cannot sign in'})
            continue
        if emp == "invited":
            push(x, {"kind": "Pending invite", "severity": "low",
                     "detail": f'{x["email"]} was invited to {x["app"]} but has not accepted yet'})
            continue
        if x.get("mfa") is False:  # None (unknown) is never a finding
            if x.get("admin") is True:
                push(x, {"kind": "Admin without MFA", "severity": "high",
                         "detail": f'{x["email"]} is {x["app"]} admin ({x["role"]}), no MFA'})
            else:
                push(x, {"kind": "No MFA", "severity": "medium",
                         "detail": f'{x["email"]} in {x["app"]} has no MFA'})
        last = None
        if x.get("last_login"):
            try:
                last = date.fromisoformat(str(x["last_login"])[:10])
            except ValueError:
                push(x, {"kind": "Invalid last-login date", "severity": "low",
                         "detail": f'{x["email"]} in {x["app"]} has an unreadable last-login date'})
        if last and last > today + timedelta(days=1):
            push(x, {"kind": "Future last-login date", "severity": "low",
                     "detail": f'{x["email"]} in {x["app"]} has a last-login date in the future ({last})'})
        elif x.get("last_login_known", True) and (
            (last is None and not x.get("last_login")) or (last and (today - last).days > 90)
        ):
            push(x, {"kind": "Dormant 90d+",
                     "severity": "high" if x.get("admin") is True else "medium",
                     "detail": (f'{x["email"]} last logged in {(today - last).days} days ago ({last}) in {x["app"]}'
                                if last else f'{x["email"]} has never logged in to {x["app"]}')})
        if x.get("external") is True:
            push(x, {"kind": "External user",
                     "severity": "high" if x.get("admin") is True else "low",
                     "detail": f'{x["email"]} is external in {x["app"]} ({x["role"] or "role unknown"})'})
    # Admin sprawl: real/sample separate; leavers/deactivated/invited/revoked excluded.
    for (sample, a), n in Counter(
        (bool(x.get("sample")), x["app"]) for x in grants
        if x.get("admin") is True and x["employment"] not in ("deactivated", "invited", "revoked", "leaver")
    ).items():
        if n > 3:
            f = {"kind": "Admin sprawl", "severity": "medium",
                 "detail": f"{a} has {n} admins — trim to ≤3"}
            if sample:
                f["sample"] = True
            active.append(f)
    rank = {"high": 0, "medium": 1, "low": 2}
    active.sort(key=lambda f: (rank[f["severity"]], f["kind"]))
    suppressed.sort(key=lambda f: (rank[f["severity"]], f["kind"]))
    live = [x for x in grants if x["employment"] not in ("revoked", "deactivated", "invited", "leaver") and not x.get("sample")]
    unknown = {
        "mfa": sum(1 for x in live if x.get("mfa") is None),
        "last_login": sum(1 for x in live if x.get("last_login_known") is False),
        "employment": sum(1 for x in grants if x["employment"] == "unknown" and not x.get("sample")),
        "external": sum(1 for x in live if x.get("external") is None),
        "admin": sum(1 for x in live if x.get("admin") is None),
    }
    real = [f for f in active if not f.get("sample")]
    return {"count": len(real), "high": sum(1 for f in real if f["severity"] == "high"),
            "findings": active, "suppressed": suppressed, "unknown": unknown,
            "sample_findings": sum(1 for f in active if f.get("sample"))}
