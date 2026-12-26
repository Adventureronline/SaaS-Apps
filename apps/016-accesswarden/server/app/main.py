from collections import Counter
from datetime import date, timedelta

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, field_validator

from . import db

app = FastAPI(title="AccessWarden API")

EMPLOYMENTS = {"active", "leaver", "deactivated", "invited"}
REVIEWS = {"approved", "revoke", "pending"}


class Grant(BaseModel):
    app: str
    email: str
    name: str = ""
    role: str = "member"
    admin: bool = False
    mfa: bool = False
    external: bool = False
    employment: str = "active"
    last_login: str = ""
    # False when the source export had no last-login column: unknown must
    # not be reported as "never logged in" (mirrors src/lib.ts).
    last_login_known: bool = True
    review: str = "pending"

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

    @field_validator("last_login")
    @classmethod
    def valid_last_login(cls, v: str) -> str:
        v = (v or "").strip()
        if not v:
            return ""
        try:
            return date.fromisoformat(v[:10]).isoformat()
        except ValueError:
            raise ValueError("last_login must be YYYY-MM-DD or empty")


class Decision(BaseModel):
    review: str


@app.get("/health")
def health():
    return {"status": "ok", "service": "accesswarden"}


@app.post("/grants", status_code=201)
def create(g: Grant):
    """Upsert by app + identity (like the app's CSV merge): re-posting a
    fresher export updates the grant and keeps its review decision."""
    return db.add(g.model_dump())


@app.get("/grants")
def list_grants():
    return db.all_grants()


@app.post("/grants/{gid}/review")
def review(gid: str, d: Decision):
    if d.review not in REVIEWS:
        raise HTTPException(422, "bad decision")
    if not db.decide(gid, d.review):
        raise HTTPException(404, "grant not found")
    return {"id": gid, "review": d.review}


@app.get("/findings")
def findings():
    """Mirror of findings() in src/lib.ts: same kinds, severities and order."""
    out = []
    grants = db.all_grants()
    today = date.today()
    for x in grants:
        inactive = x["employment"] in ("deactivated", "invited")
        if x["employment"] == "leaver":
            out.append({"kind": "Leaver still has access", "severity": "high",
                        "detail": f'{x["email"]} left but still in {x["app"]} ({x["role"]}) — revoke today'})
        if x["employment"] == "deactivated":
            out.append({"kind": "Deactivated/suspended account", "severity": "low",
                        "detail": f'{x["email"]} is deactivated/suspended in {x["app"]} — cannot sign in'})
        if x["employment"] == "invited":
            out.append({"kind": "Pending invite", "severity": "low",
                        "detail": f'{x["email"]} was invited to {x["app"]} but has not accepted yet'})
        if not inactive and x["admin"] and not x["mfa"]:
            out.append({"kind": "Admin without MFA", "severity": "high",
                        "detail": f'{x["email"]} is {x["app"]} admin ({x["role"]}), no MFA'})
        elif not inactive and not x["mfa"]:
            out.append({"kind": "No MFA", "severity": "medium",
                        "detail": f'{x["email"]} in {x["app"]} has no MFA'})
        last = None
        if x.get("last_login"):
            try:
                last = date.fromisoformat(str(x["last_login"])[:10])
            except ValueError:
                out.append({"kind": "Invalid last-login date", "severity": "low",
                            "detail": f'{x["email"]} in {x["app"]} has an unreadable last-login date'})
        if not inactive and last and last > today + timedelta(days=1):
            out.append({"kind": "Future last-login date", "severity": "low",
                        "detail": f'{x["email"]} in {x["app"]} has a last-login date in the future ({last})'})
        elif not inactive and x.get("last_login_known", True) and (last is None and not x.get("last_login") or last and (today - last).days > 90):
            out.append({"kind": "Dormant 90d+", "severity": "high" if x["admin"] else "medium",
                        "detail": (f'{x["email"]} last logged in {(today - last).days} days ago ({last}) in {x["app"]}'
                                   if last else f'{x["email"]} has never logged in to {x["app"]}')})
        if not inactive and x["external"]:
            out.append({"kind": "External user", "severity": "high" if x["admin"] else "low",
                        "detail": f'{x["email"]} is external in {x["app"]} ({x["role"]})'})
    for a, n in Counter(x["app"] for x in grants
                         if x["admin"] and x["employment"] not in ("deactivated", "invited")).items():
        if n > 3:
            out.append({"kind": "Admin sprawl", "severity": "medium",
                        "detail": f"{a} has {n} admins — trim to ≤3"})
    rank = {"high": 0, "medium": 1, "low": 2}
    out.sort(key=lambda f: (rank[f["severity"]], f["kind"]))
    return {"count": len(out), "high": sum(1 for f in out if f["severity"] == "high"), "findings": out}
