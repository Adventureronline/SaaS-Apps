import hashlib, json, re, uuid
from datetime import date, datetime, timezone
from fastapi import FastAPI, UploadFile, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator
from .db import DB

VERSION = "0.3.0"
app = FastAPI(title="VaultVerify API", version=VERSION)
db = DB()
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


def _check_date(v: str, label: str) -> str:
    """Empty means unknown/today depending on handler; otherwise a real, non-future date."""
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


def _parse_ts(v) -> datetime | None:
    if not isinstance(v, str) or not v.strip():
        return None
    try:
        d = datetime.fromisoformat(v.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _clean_timestamps(values) -> list[str]:
    """Validate backup timestamps: real, not future; deduped, newest first."""
    out = set()
    for v in values or []:
        d = _parse_ts(v)
        if d is None:
            raise ValueError(f"backup timestamp {v!r} is not a valid ISO timestamp")
        if d > datetime.now(timezone.utc):
            raise ValueError("backup timestamp cannot be in the future")
        out.add(d.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"))
    return sorted(out, reverse=True)[:100]


def _redact(s: str) -> str:
    s = re.sub(r"([a-z][a-z0-9+.-]*://)[^/@\s]+@", r"\1***@", s or "", flags=re.I)
    return re.sub(r"\b(password|passwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*\S+",
                  r"\1=***", s, flags=re.I)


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
    # 0 = unknown (imported jobs whose source carries no target) — never a pass.
    retention_days: int = Field(default=0, ge=0, le=3650)
    last_success: str = ""  # empty = unknown, not faked as today
    owner: str = ""
    rto_target_min: int = Field(default=0, ge=0, le=10080)
    rpo_target_min: int = Field(default=0, ge=0, le=43200)
    immutable: bool | None = None  # None = unknown, never reads as safe
    backup_timestamps: list[str] = []
    provenance: str = ""
    imported_at: str = ""
    external_key: str = ""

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

    @field_validator("backup_timestamps")
    @classmethod
    def timestamps_valid(cls, v: list[str]) -> list[str]:
        return _clean_timestamps(v)


class Drill(BaseModel):
    job_id: str
    result: str
    rto_actual_min: int = Field(ge=0, le=10080)
    rpo_actual_min: int = Field(ge=0, le=43200)
    checksum_ok: bool | None = None
    notes: str = ""
    date: str = ""
    rpo_source: str = "manual"  # manual | derived (from backup_point_at)
    backup_point_at: str = ""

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

    @field_validator("rpo_source")
    @classmethod
    def rpo_source_valid(cls, v: str) -> str:
        if v not in ("manual", "derived"):
            raise ValueError("rpo_source must be manual or derived")
        return v

    @field_validator("backup_point_at")
    @classmethod
    def backup_point_valid(cls, v: str) -> str:
        v = (v or "").strip()
        if not v:
            return v
        d = _parse_ts(v)
        if d is None:
            raise ValueError("backup_point_at must be an ISO timestamp")
        if d > datetime.now(timezone.utc):
            raise ValueError("backup_point_at cannot be in the future")
        return d.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


JOB_FIELDS = ("name", "source", "schedule", "retention_days", "last_success", "owner",
              "rto_target_min", "rpo_target_min", "immutable", "backup_timestamps",
              "provenance", "imported_at", "external_key")


def _job_row(j: Job) -> dict:
    d = j.model_dump()
    d["source"] = _redact(d["source"])
    d["external_key"] = _redact(d["external_key"])
    d["immutable"] = None if d["immutable"] is None else int(d["immutable"])
    d["backup_timestamps"] = json.dumps(d["backup_timestamps"])
    return d


def _job_out(row: dict) -> dict:
    r = dict(row)
    try:
        r["backup_timestamps"] = json.loads(r.get("backup_timestamps") or "[]")
    except (ValueError, TypeError):
        r["backup_timestamps"] = []
    if r.get("immutable") is not None:
        r["immutable"] = bool(r["immutable"])
    return r


@app.get("/health")
def health():
    return {"status": "ok", "service": "vaultverify", "version": VERSION}


@app.post("/jobs")
def create_job(j: Job):
    """Create, or — when external_key matches — refresh evidence in place
    (re-import dedupes instead of double-counting; hand-set fields survive)."""
    d = _job_row(j)
    if d["external_key"]:
        cur = db.one("SELECT * FROM jobs WHERE external_key=?", (d["external_key"],))
        if cur:
            cur_ts = _job_out(cur)["backup_timestamps"]
            merged = _clean_timestamps([*cur_ts, *j.backup_timestamps])
            last_success = max([x for x in (cur.get("last_success"), d["last_success"]) if x],
                               default="")
            db.q("UPDATE jobs SET last_success=?,backup_timestamps=?,provenance=?,imported_at=?,"
                 "source=CASE WHEN source='' OR source IS NULL THEN ? ELSE source END WHERE id=?",
                 (last_success, json.dumps(merged), d["provenance"] or cur.get("provenance"),
                  d["imported_at"] or cur.get("imported_at"), d["source"], cur["id"]))
            return JSONResponse(status_code=200,
                                content=_job_out(db.one("SELECT * FROM jobs WHERE id=?", (cur["id"],))))
    i = uuid.uuid4().hex[:10]
    db.q(f"INSERT INTO jobs(id,{','.join(JOB_FIELDS)}) VALUES({','.join('?' * (len(JOB_FIELDS) + 1))})",
         (i, *[d[f] for f in JOB_FIELDS]))
    return JSONResponse(status_code=201,
                        content=_job_out(db.one("SELECT * FROM jobs WHERE id=?", (i,))))


@app.get("/jobs")
def jobs():
    return [_job_out(r) for r in db.all("SELECT * FROM jobs ORDER BY name")]


@app.put("/jobs/{job_id}")
def update_job(job_id: str, j: Job):
    """Edit in place; drill history is untouched."""
    if not db.one("SELECT id FROM jobs WHERE id=?", (job_id,)):
        raise HTTPException(404, "job not found")
    d = _job_row(j)
    db.q(f"UPDATE jobs SET {','.join(f + '=?' for f in JOB_FIELDS)} WHERE id=?",
         (*[d[f] for f in JOB_FIELDS], job_id))
    return _job_out(db.one("SELECT * FROM jobs WHERE id=?", (job_id,)))


DRILL_FIELDS = ("job_id", "date", "result", "rto_actual_min", "rpo_actual_min",
                "checksum_ok", "notes", "rpo_source", "backup_point_at")


def _drill_row(d: Drill) -> dict:
    r = d.model_dump()
    r["date"] = r["date"] or str(date.today())
    r["checksum_ok"] = None if r["checksum_ok"] is None else int(r["checksum_ok"])
    return r


@app.post("/drills", status_code=201)
def create_drill(d: Drill):
    if not db.one("SELECT id FROM jobs WHERE id=?", (d.job_id,)):
        raise HTTPException(404, "job not found")
    i = uuid.uuid4().hex[:10]
    r = _drill_row(d)
    db.q(f"INSERT INTO drills(id,{','.join(DRILL_FIELDS)},created_at) "
         f"VALUES({','.join('?' * (len(DRILL_FIELDS) + 2))})",
         (i, *[r[f] for f in DRILL_FIELDS], datetime.now(timezone.utc).isoformat()))
    return {"id": i, **d.model_dump(), "date": r["date"]}


@app.put("/drills/{drill_id}")
def update_drill(drill_id: str, d: Drill):
    if not db.one("SELECT id FROM drills WHERE id=?", (drill_id,)):
        raise HTTPException(404, "drill not found")
    if not db.one("SELECT id FROM jobs WHERE id=?", (d.job_id,)):
        raise HTTPException(404, "job not found")
    r = _drill_row(d)
    db.q(f"UPDATE drills SET {','.join(f + '=?' for f in DRILL_FIELDS)} WHERE id=?",
         (*[r[f] for f in DRILL_FIELDS], drill_id))
    return {"id": drill_id, **d.model_dump(), "date": r["date"]}


@app.get("/drills")
def drills():
    return db.all("SELECT * FROM drills ORDER BY date DESC, created_at DESC")


def _age_days(iso) -> int | None:
    """Days since an ISO date; None for empty/legacy/invalid stored values."""
    if not iso:
        return None
    try:
        return (date.today() - date.fromisoformat(str(iso))).days
    except (ValueError, TypeError):
        return None


def _worst_interval_min(timestamps) -> int | None:
    pts = sorted({d for d in (_parse_ts(t) for t in timestamps or []) if d}, reverse=True)
    if len(pts) < 2:
        return None
    return round(max((pts[i] - pts[i + 1]).total_seconds() / 60 for i in range(len(pts) - 1)))


@app.get("/coverage")
def coverage():
    rows = []
    for j in jobs():
        last = db.one("SELECT * FROM drills WHERE job_id=? ORDER BY date DESC, created_at DESC LIMIT 1", (j["id"],))
        gaps = []
        backup_age = _age_days(j.get("last_success"))
        if not j.get("last_success"):
            gaps.append("last backup success unknown — not assessed")
        elif backup_age is None:
            gaps.append("last backup success date is invalid")
        elif backup_age < 0:
            gaps.append("last backup success is in the future — check the date")
        elif backup_age > schedule_grace_days(j.get("schedule") or ""):
            gaps.append(f"last backup success {backup_age}d ago (schedule: {j.get('schedule') or 'daily'})")
        if not j.get("retention_days"):
            gaps.append("retention unknown — not assessed")
        if not j.get("rto_target_min"):
            gaps.append("RTO target unknown — not assessed")
        if not j.get("rpo_target_min"):
            gaps.append("RPO target unknown — not assessed")
        if j.get("immutable") is False:
            gaps.append("no immutability / air-gap — a ransomware event can delete these backups")
        elif j.get("immutable") is not True:
            gaps.append("immutability / air-gap unknown — not assessed")
        worst = _worst_interval_min(j.get("backup_timestamps"))
        if worst is not None and j.get("rpo_target_min") and worst > j["rpo_target_min"]:
            gaps.append(f"backup interval up to {worst}m > RPO target {j['rpo_target_min']}m "
                        f"(derived from {len(j['backup_timestamps'])} backup timestamps)")
        untested = _age_days(last.get("date")) if last else None
        if not last:
            gaps.append("never restore-tested")
        else:
            if untested is None:
                gaps.append("last drill date is invalid")
            elif untested < 0:
                gaps.append("last drill date is in the future — check the date")
            elif untested > 30:
                gaps.append(f"untested {untested}d (>30)")
            if last["result"] == "fail":
                gaps.append("last drill FAILED")
            elif last["result"] == "partial":
                gaps.append("last drill only partial — not a full restore")
            if last["checksum_ok"] == 0:
                gaps.append("checksum mismatch")
            elif last["checksum_ok"] is None:
                gaps.append("checksum not verified in last drill")
            if last["rto_actual_min"] is None:
                gaps.append("RTO actual unknown — not assessed")
            elif j.get("rto_target_min") and last["rto_actual_min"] > j["rto_target_min"]:
                gaps.append("RTO over target")
            if last["rpo_actual_min"] is None:
                gaps.append("RPO actual unknown — not assessed")
            elif j.get("rpo_target_min") and last["rpo_actual_min"] > j["rpo_target_min"]:
                gaps.append("RPO over target")
        # Verified = recent passing drill WITH checksum proof and no other gap,
        # matching the app. Unknowns block it; a pass alone does not count.
        verified = bool(last and last["result"] == "pass" and last["checksum_ok"] == 1 and not gaps)
        rows.append({"job": j, "last_drill": last, "gaps": gaps, "verified": verified,
                     "untested_days": untested, "derived_worst_interval_min": worst})
    v = sum(r["verified"] for r in rows)
    due = [{"job_id": r["job"]["id"], "job": r["job"]["name"], "untested_days": r["untested_days"],
            "reason": "never restore-tested" if not r["last_drill"]
                      else f"untested {r['untested_days']}d (>30)"}
           for r in rows if not r["last_drill"] or (r["untested_days"] or 0) > 30]
    due.sort(key=lambda x: x["untested_days"] if x["untested_days"] is not None else 10 ** 9,
             reverse=True)
    # Empty vault = unknown / not assessed (pct null), never 0%.
    return {"verified": v, "total": len(rows), "assessed": bool(rows),
            "pct": round(v / len(rows) * 100) if rows else None,
            "rows": rows, "drill_due": due}


@app.get("/drill-due")
def drill_due():
    return coverage()["drill_due"]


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
