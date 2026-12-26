"""ShieldScore API — same transparent scoring as the app.

Score is out of 100 (weights sum to 100): yes=full, partial=half,
no/unknown=0. Controls missing from a submission count as unknown (0),
never silently rescaled. Duplicate ids and unrecognised statuses are
rejected with 422 instead of being double-counted or guessed.
"""
import json
import math
import os
import sqlite3

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="ShieldScore API")
DB = os.environ.get("SQLITE_PATH", "shieldscore.db")
CONTROLS = [("mfa", 15), ("backup", 15), ("patch", 12), ("edr", 10), ("dmarc", 10),
            ("passwords", 8), ("training", 7), ("access", 8), ("encryption", 7), ("incident", 8)]
WEIGHTS = dict(CONTROLS)
POINTS = {"yes": 1.0, "partial": 0.5, "no": 0.0, "unknown": 0.0}


def db():
    c = sqlite3.connect(DB)
    c.execute("CREATE TABLE IF NOT EXISTS assessments("
              "id INTEGER PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP,"
              "score INTEGER, payload TEXT)")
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
    return {c["id"]: c["status"] for c in controls}


def compute(controls):
    """Weighted score /100; unsubmitted controls count as unknown (0)."""
    statuses = _validate(controls)
    # half-up rounding, matching the frontend Math.round (Python round() is banker's)
    return math.floor(sum(w * POINTS[statuses.get(cid, "unknown")] for cid, w in CONTROLS) + 0.5)


def grade(s):
    return "Strong" if s >= 85 else "Fair" if s >= 65 else "At risk" if s >= 45 else "Exposed"


@app.get("/health")
def health():
    return {"ok": True, "service": "shieldscore"}


@app.post("/assessments")
def create(a: Assessment):
    s = compute(a.controls)
    statuses = {c["id"]: c["status"] for c in a.controls}
    gaps = sorted(
        ({"id": cid, "status": statuses.get(cid, "unknown"),
          "lost": w * (1 - POINTS[statuses.get(cid, "unknown")])}
         for cid, w in CONTROLS if statuses.get(cid, "unknown") != "yes"),
        key=lambda x: (-x["lost"], x["id"]))
    c = db()
    cur = c.execute("INSERT INTO assessments(score,payload) VALUES(?,?)",
                    (s, json.dumps(a.controls)))
    c.commit()
    return {"id": cur.lastrowid, "score": s, "grade": grade(s), "gaps": gaps}


@app.get("/assessments")
def list_all():
    c = db()
    return [{"id": r[0], "created": r[1], "score": r[2]}
            for r in c.execute("SELECT id,created,score FROM assessments ORDER BY id DESC LIMIT 100")]


@app.get("/trend")
def trend():
    c = db()
    return [{"created": r[0], "score": r[1]}
            for r in c.execute("SELECT created,score FROM assessments ORDER BY id")]
