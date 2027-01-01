"""ShieldScore API — same transparent scoring as the app (v0.3.0).

Score is out of 100 (weights sum to 100): yes=full, partial=half, no=0.
Unknown / unsubmitted controls are NOT assessed: they contribute 0 to the
floor score but are never a pass or a fail, and if nothing is assessed the
score is null ("Not assessed"), never 0 / "Exposed". An all-"no" assessment
legitimately scores 0 / "Exposed".

Evidence freshness (same rule as the app): evidenceDate within 365 days =
fresh (full contribution); older = stale, needs re-verify (halved);
missing/invalid/future date = freshness unknown, not fresh (halved).
Duplicate ids and unrecognised statuses are rejected with 422 instead of
being double-counted or guessed. Framework mapping is indicative only,
not Cyber Essentials / NIST CSF certification.
"""
import datetime
import json
import math
import os
import sqlite3

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

VERSION = "0.3.0"
app = FastAPI(title="ShieldScore API", version=VERSION)
DB = os.environ.get("SQLITE_PATH", "shieldscore.db")
# (id, weight, Cyber Essentials theme (indicative), NIST CSF 2.0 category (indicative))
CONTROLS = [
    ("mfa", 15, "User access control", "PR.AA"),
    ("backup", 15, "Secure configuration (indicative)", "PR.DS / RC.RP"),
    ("patch", 12, "Security update management", "PR.PS"),
    ("edr", 10, "Malware protection", "DE.CM / PR.PS"),
    ("dmarc", 10, "Secure configuration (indicative)", "PR.DS / PR.AA"),
    ("passwords", 8, "User access control", "PR.AA"),
    ("training", 7, "User access control (indicative)", "PR.AT"),
    ("access", 8, "User access control", "PR.AA"),
    ("encryption", 7, "Secure configuration", "PR.DS"),
    ("incident", 8, "No direct CE theme (indicative)", "RS.MA / GV.RM"),
]
WEIGHTS = {cid: w for cid, w, _, _ in CONTROLS}
POINTS = {"yes": 1.0, "partial": 0.5, "no": 0.0, "unknown": 0.0}
STALE_AFTER_DAYS = 365


def db():
    c = sqlite3.connect(DB)
    c.execute("CREATE TABLE IF NOT EXISTS assessments("
              "id INTEGER PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP,"
              "score INTEGER, payload TEXT)")  # score NULL = not assessed
    return c


class Assessment(BaseModel):
    controls: list[dict]


def _validate(controls):
    seen = set()
    for c in controls:
        cid = c.get("id")
        if cid not in WEIGHTS:
            raise HTTPException(422, f"unknown control {cid!r}")
        if cid in seen:
            raise HTTPException(422, f"duplicate control {cid!r}")
        seen.add(cid)
        if c.get("status") not in POINTS:
            raise HTTPException(422, f"invalid status {c.get('status')!r} for {cid} "
                                     f"(expected one of {sorted(POINTS)})")
    return {c["id"]: c for c in controls}


def freshness(evidence_date, today=None):
    """fresh | stale | unknown — unknown date is never fresh."""
    today = today or datetime.date.today()
    try:
        d = datetime.date.fromisoformat(str(evidence_date))
    except (TypeError, ValueError):
        return "unknown"
    age = (today - d).days
    if age < 0:
        return "unknown"  # future-dated evidence cannot be fresh proof
    return "stale" if age > STALE_AFTER_DAYS else "fresh"


def _contribution(cid, control, today=None):
    base = WEIGHTS[cid] * POINTS[control.get("status", "unknown")]
    if not base:
        return 0.0
    date = control.get("evidenceDate", control.get("evidence_date", ""))
    return base if freshness(date, today) == "fresh" else base / 2


def compute(controls, today=None):
    """Weighted score /100, or None when nothing is assessed."""
    by_id = _validate(controls)
    if not any(c.get("status") != "unknown" for c in by_id.values()):
        return None
    total = sum(_contribution(cid, by_id.get(cid, {"status": "unknown"}), today)
                for cid, *_ in CONTROLS)
    # half-up rounding, matching the frontend Math.round (Python round() is banker's)
    return math.floor(total + 0.5)


def grade(s):
    if s is None:
        return "Not assessed"
    return "Strong" if s >= 85 else "Fair" if s >= 65 else "At risk" if s >= 45 else "Exposed"


@app.get("/health")
def health():
    return {"ok": True, "service": "shieldscore", "version": VERSION}


@app.post("/assessments")
def create(a: Assessment):
    s = compute(a.controls)
    by_id = {c["id"]: c for c in a.controls}
    gaps = sorted(
        ({"id": cid, "status": by_id.get(cid, {}).get("status", "unknown"),
          "lost": w - _contribution(cid, by_id.get(cid, {"status": "unknown"})),
          "freshness": ("not assessed" if by_id.get(cid, {}).get("status", "unknown") == "unknown"
                        else freshness(by_id.get(cid, {}).get(
                            "evidenceDate", by_id.get(cid, {}).get("evidence_date", "")))),
          "cyberEssentialsIndicative": ce, "nistCsfIndicative": nist}
         for cid, w, ce, nist in CONTROLS
         if w - _contribution(cid, by_id.get(cid, {"status": "unknown"})) > 0),
        key=lambda x: (-x["lost"], x["id"]))
    assessed = sum(w for cid, w, *_ in CONTROLS
                   if by_id.get(cid, {}).get("status", "unknown") != "unknown")
    c = db()
    cur = c.execute("INSERT INTO assessments(score,payload) VALUES(?,?)",
                    (s, json.dumps(a.controls)))
    c.commit()
    return {"id": cur.lastrowid, "score": s, "grade": grade(s), "gaps": gaps,
            "assessedWeight": assessed, "unknownWeight": 100 - assessed,
            "version": VERSION}


@app.get("/assessments")
def list_all():
    c = db()
    return [{"id": r[0], "created": r[1], "score": r[2],
             "grade": grade(r[2])}
            for r in c.execute("SELECT id,created,score FROM assessments ORDER BY id DESC LIMIT 100")]


@app.get("/trend")
def trend():
    c = db()
    return [{"created": r[0], "score": r[1]}
            for r in c.execute("SELECT created,score FROM assessments ORDER BY id")]
