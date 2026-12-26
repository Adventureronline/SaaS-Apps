import hashlib, re, uuid
from datetime import date, datetime, timezone
from fastapi import FastAPI, UploadFile, HTTPException
from pydantic import BaseModel, Field, field_validator
from .db import DB

app = FastAPI(title="VaultVerify API", version="0.1.0")
db = DB()
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


def _check_date(v: str, label: str) -> str:
    """Empty means 'today' (filled in by the handler); otherwise a real, non-future date."""
    v = (v or "").strip()
    if not v:
        return v
    try:
        d = date.fromisoformat(v)
    except ValueError:
        raise ValueError(f"{label} must be a real date (YYYY-MM-DD)")
    if d > date.today():
        raise ValueError(f"{label} cannot be in the future")
    return v


def schedule_grace_days(schedule: str) -> int:
    s = (schedule or "").lower()
    if "hour" in s:
        return 1
    if "week" in s:
        return 8
    if "month" in s:
        return 32
    return 2  # daily / unknown


class Job(BaseModel):
    name: str
    source: str = ""
    schedule: str = "daily"
    retention_days: int = Field(default=30, ge=1, le=3650)
    last_success: str = ""
    owner: str = ""
    rto_target_min: int = Field(default=240, ge=1, le=10080)
    rpo_target_min: int = Field(default=1440, ge=1, le=43200)

    @field_validator("name")
    @classmethod
    def name_required(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("name is required")
        return v

    @field_validator("last_success")
    @classmethod
    def last_success_valid(cls, v: str) -> str:
        return _check_date(v, "last_success")


class Drill(BaseModel):
    job_id: str
    result: str
    rto_actual_min: int = Field(ge=0, le=10080)
    rpo_actual_min: int = Field(ge=0, le=43200)
    checksum_ok: bool | None = None
    notes: str = ""
    date: str = ""

    @field_validator("result")
    @classmethod
    def result_valid(cls, v: str) -> str:
        if v not in ("pass", "partial", "fail"):
            raise ValueError("result must be pass/partial/fail")
        return v

    @field_validator("date")
    @classmethod
    def date_valid(cls, v: str) -> str:
        return _check_date(v, "date")


@app.get("/health")
def health():
    return {"status": "ok", "service": "vaultverify"}


@app.post("/jobs", status_code=201)
def create_job(j: Job):
    i = uuid.uuid4().hex[:10]
    last_success = j.last_success or str(date.today())
    db.q("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?)",
         (i, j.name, j.source, j.schedule, j.retention_days, last_success,
          j.owner, j.rto_target_min, j.rpo_target_min))
    return {"id": i, **j.model_dump(), "last_success": last_success}


@app.get("/jobs")
def jobs():
    return db.all("SELECT * FROM jobs ORDER BY name")


@app.post("/drills", status_code=201)
def create_drill(d: Drill):
    if not db.one("SELECT id FROM jobs WHERE id=?", (d.job_id,)):
        raise HTTPException(404, "job not found")
    i = uuid.uuid4().hex[:10]
    drill_date = d.date or str(date.today())
    db.q("INSERT INTO drills VALUES(?,?,?,?,?,?,?,?,?)",
         (i, d.job_id, drill_date, d.result, d.rto_actual_min, d.rpo_actual_min,
          None if d.checksum_ok is None else int(d.checksum_ok), d.notes,
          datetime.now(timezone.utc).isoformat()))
    return {"id": i, **d.model_dump(), "date": drill_date}


@app.get("/drills")
def drills():
    return db.all("SELECT * FROM drills ORDER BY date DESC, created_at DESC")


def _age_days(iso) -> int | None:
    """Days since an ISO date; None for legacy/invalid stored values (never 500)."""
    try:
        return (date.today() - date.fromisoformat(str(iso))).days
    except (ValueError, TypeError):
        return None


@app.get("/coverage")
def coverage():
    rows = []
    for j in jobs():
        last = db.one("SELECT * FROM drills WHERE job_id=? ORDER BY date DESC, created_at DESC LIMIT 1", (j["id"],))
        gaps = []
        backup_age = _age_days(j.get("last_success"))
        if backup_age is None:
            gaps.append("last backup success date is invalid")
        elif backup_age < 0:
            gaps.append("last backup success is in the future — check the date")
        elif backup_age > schedule_grace_days(j.get("schedule") or ""):
            gaps.append(f"last backup success {backup_age}d ago (schedule: {j.get('schedule') or 'daily'})")
        if not last:
            gaps.append("never restore-tested")
        else:
            age = _age_days(last.get("date"))
            if age is None:
                gaps.append("last drill date is invalid")
            elif age < 0:
                gaps.append("last drill date is in the future — check the date")
            elif age > 30:
                gaps.append(f"untested {age}d (>30)")
            if last["result"] == "fail":
                gaps.append("last drill FAILED")
            elif last["result"] == "partial":
                gaps.append("last drill only partial — not a full restore")
            if last["checksum_ok"] == 0:
                gaps.append("checksum mismatch")
            elif last["checksum_ok"] is None:
                gaps.append("checksum not verified in last drill")
            if last["rto_actual_min"] is not None and last["rto_actual_min"] > j["rto_target_min"]:
                gaps.append("RTO over target")
            if last["rpo_actual_min"] is not None and last["rpo_actual_min"] > j["rpo_target_min"]:
                gaps.append("RPO over target")
        # Verified = recent passing drill WITH checksum proof and no other gap,
        # matching the app. A pass without checksum proof does not count.
        verified = bool(last and last["result"] == "pass" and last["checksum_ok"] == 1 and not gaps)
        rows.append({"job": j, "last_drill": last, "gaps": gaps, "verified": verified})
    v = sum(r["verified"] for r in rows)
    return {"verified": v, "total": len(rows),
            "pct": round(v / len(rows) * 100) if rows else 0, "rows": rows}


@app.post("/hash")
async def hash_file(file: UploadFile, expected: str = ""):
    expected_norm = re.sub(r"\s+", "", expected or "").lower()
    if expected_norm and not SHA256_RE.match(expected_norm):
        raise HTTPException(422, "expected must be a full SHA-256 hash (64 hex characters)")
    h = hashlib.sha256()
    size = 0
    while chunk := await file.read(1024 * 1024):
        h.update(chunk)
        size += len(chunk)
    digest = h.hexdigest()
    return {"filename": file.filename, "size": size, "sha256": digest,
            "match": (digest == expected_norm) if expected_norm else None}
