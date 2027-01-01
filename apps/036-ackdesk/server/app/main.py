"""AckDesk API v0.1.0 — mirrors policy acknowledgement coverage. Zero AI calls.
Unknown never reads as compliant or 0; old-version ack = stale; leavers excluded.
No key handling: secret-named fields and secret-shaped values are rejected (422)."""
import re
from datetime import date, timedelta
from typing import Literal, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from . import db

app = FastAPI(title="AckDesk API", version="0.1.0")
SECRET_KEY = re.compile(r"(api[_-]?key|secret|password|passwd|token|credential|private[_-]?key)", re.I)
SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|AKIA[A-Z0-9]{12,}|xox[bap]-[A-Za-z0-9-]{8,})")


@app.exception_handler(RequestValidationError)
async def validation_handler(_: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "validation error"})


def scan_secrets(obj) -> bool:
    if isinstance(obj, dict):
        return any(SECRET_KEY.search(str(k)) or scan_secrets(v) for k, v in obj.items())
    if isinstance(obj, list):
        return any(scan_secrets(x) for x in obj)
    return isinstance(obj, str) and bool(SECRET_VALUE.search(obj))


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str
    version: str
    effective: Optional[date] = None
    owner: str = ""
    ack_due_days: Optional[int] = Field(default=None, ge=0)
    sample: bool = False


class Person(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = ""
    name: str = ""
    email: str = ""
    team: str = ""
    manager: str = ""
    status: Literal["active", "leaver", "unknown"] = "unknown"
    sample: bool = False


class Ack(BaseModel):
    model_config = ConfigDict(extra="forbid")
    person_key: str
    policy_name: str
    version: str
    acked_at: Optional[date] = None
    sample: bool = False


class CoverageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    policies: list[Policy] = []
    people: list[Person] = []
    acks: list[Ack] = []
    today: Optional[date] = None


def norm(s: str) -> str:
    return " ".join((s or "").strip().lower().split())


def ver_key(v: str):
    return [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", v)]


def current_policies(policies: list[Policy]) -> list[Policy]:
    by_name: dict[str, Policy] = {}
    for p in policies:
        cur = by_name.get(norm(p.name))
        if cur is None or (p.effective or date.min, ver_key(p.version)) > (cur.effective or date.min, ver_key(cur.version)):
            by_name[norm(p.name)] = p
    return sorted(by_name.values(), key=lambda p: p.name.lower())


def coverage(policy: Policy, people: list[Person], acks: list[Ack], today: date) -> dict:
    due = policy.effective + timedelta(days=policy.ack_due_days) if policy.effective and policy.ack_due_days is not None else None
    relevant = [a for a in acks if norm(a.policy_name) == norm(policy.name)]
    rows, leavers, unknown_status = [], 0, 0
    for person in people:
        if person.status == "leaver":
            leavers += 1
            continue
        if person.status == "unknown":
            unknown_status += 1
            continue
        keys = {norm(person.email), norm(person.id), norm(person.name)} - {""}
        mine = [a for a in relevant if norm(a.person_key) in keys]
        current = [a for a in mine if norm(a.version) == norm(policy.version)]
        valid = [a for a in current if a.acked_at and a.acked_at <= today]
        if valid:
            best = max(valid, key=lambda a: a.acked_at)
            state, acked_at, acked_version = "compliant", best.acked_at, best.version
        elif any(a.acked_at and a.acked_at > today for a in current):
            state, acked_at, acked_version = "future-date", max(a.acked_at for a in current if a.acked_at), policy.version
        elif current:
            state, acked_at, acked_version = "unknown-date", None, policy.version
        elif mine:
            latest = max(mine, key=lambda a: ver_key(a.version))
            state, acked_at, acked_version = "stale-version", latest.acked_at, latest.version
        else:
            state, acked_at, acked_version = "never-acked", None, None
        rows.append({
            "person": person.name or person.email, "email": person.email, "team": person.team,
            "manager": person.manager, "state": state,
            "acked_at": acked_at.isoformat() if acked_at else None,
            "acked_version": acked_version,
            "overdue": state != "compliant" and due is not None and today > due,
            "days_to_due": (due - today).days if due else None,
        })
    count = lambda s: sum(1 for r in rows if r["state"] == s)
    eligible, compliant = len(rows), count("compliant")
    return {
        "policy": policy.name, "version": policy.version,
        "effective": policy.effective.isoformat() if policy.effective else None,
        "due_date": due.isoformat() if due else None,
        "eligible": eligible, "compliant": compliant,
        "stale": count("stale-version"), "never": count("never-acked"),
        "unknown_date": count("unknown-date"), "future_date": count("future-date"),
        "leavers_excluded": leavers, "unknown_status": unknown_status,
        "pct": round(compliant / eligible * 1000) / 10 if eligible else None,
        "rows": rows,
    }


@app.get("/health")
def health():
    return {"app": "AckDesk", "version": "0.1.0", "llm_calls": 0}


@app.post("/coverage")
async def analyze(request: Request):
    raw = await request.json()
    if scan_secrets(raw):
        return JSONResponse(status_code=422, content={"detail": "secret fields/values are not accepted"})
    try:
        body = CoverageIn.model_validate(raw)
    except ValidationError:
        return JSONResponse(status_code=422, content={"detail": "validation error"})
    today = body.today or date.today()
    policies = [p for p in body.policies if not p.sample]
    people = [p for p in body.people if not p.sample]
    acks = [a for a in body.acks if not a.sample]
    result = [coverage(p, people, acks, today) for p in current_policies(policies)]
    try:
        db.init()
        db.log_analysis(len(people), sum(c["compliant"] for c in result), len(result))
    except Exception:
        pass  # counts-only log is best-effort; coverage answer stands
    return {"today": today.isoformat(), "coverage": result}
