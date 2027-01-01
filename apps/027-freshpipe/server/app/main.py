"""FreshPipe API — mirrors the app's freshness maths. Zero LLM calls.
Honesty rules match the client: missing/unparseable timestamp = UNKNOWN (never
fresh); future timestamp = clock-skew, excluded from lag; no success ever =
NEVER RAN; latest run failed = FAILED with lag still shown."""
import statistics, uuid
from datetime import datetime, timezone
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from .db import conn, init

app = FastAPI(title="FreshPipe API", version="0.1.0")
init()


class RunIn(BaseModel):
    pipeline: str
    owner: str = ""
    interval_min: float | None = Field(default=None, gt=0)
    sla_min: float | None = Field(default=None, gt=0)
    ts: str = ""  # missing/unparseable kept -> UNKNOWN, never guessed
    status: str = "unknown"
    rows_written: int | None = Field(default=None, ge=0)
    downstream: list[str] = []


def map_status(s: str) -> str:
    s = (s or "").strip().lower()
    if s in {"success", "succeeded", "passed", "pass", "ok", "complete", "completed", "finished"}:
        return "success"
    if s in {"failed", "failure", "error", "errored", "upstream_failed", "fail"}:
        return "failed"
    if s in {"running", "in_progress", "queued", "started"}:
        return "running"
    return "unknown"


def parse_ts(ts: str):
    if not ts:
        return None
    try:
        d = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def evaluate(rows: list[dict], now: datetime) -> list[dict]:
    groups: dict[str, list[dict]] = {}
    for r in rows:
        groups.setdefault(r["pipeline"], []).append(r)
    out = []
    for pipeline, rs in groups.items():
        dated = [(parse_ts(r["ts"]), r) for r in rs]
        dated = [(t, r) for t, r in dated if t is not None]
        clock_skew = any(t > now for t, _ in dated)
        past = sorted([(t, r) for t, r in dated if t <= now], key=lambda x: x[0])
        successes = [(t, r) for t, r in past if r["status"] == "success"]
        last_success = successes[-1] if successes else None
        last_run = past[-1] if past else None
        cfg = list(reversed(rs))
        interval = next((r["interval_min"] for r in cfg if r["interval_min"]), None)
        sla = next((r["sla_min"] for r in cfg if r["sla_min"]), None)
        owner = next((r["owner"] for r in cfg if r["owner"]), "")
        downstream = sorted({d for r in rs for d in (r["downstream"] or "").split(";") if d})
        lag = max(0.0, (now - last_success[0]).total_seconds() / 60) if last_success else None
        missed = int(lag // interval) if lag is not None and interval else None
        latest_rows = last_success[1]["rows_written"] if last_success else None
        prior = [r["rows_written"] for _, r in successes[:-1] if r["rows_written"] is not None]
        median_prior = statistics.median(prior) if prior else None
        silent = latest_rows == 0 and median_prior is not None and median_prior > 0
        anomaly = None
        if latest_rows and median_prior and len(prior) >= 2:
            if latest_rows < 0.5 * median_prior:
                anomaly = "low"
            elif latest_rows > 2 * median_prior:
                anomaly = "high"
        if not past:
            status = "UNKNOWN"
        elif not last_success:
            status = "NEVER RAN"
        elif last_run and last_run[1]["status"] == "failed" and last_run[0] >= last_success[0]:
            status = "FAILED"
        elif not sla:
            status = "UNKNOWN"
        elif lag > sla:
            status = "STALE"
        elif lag > 0.75 * sla:
            status = "AT RISK"
        else:
            status = "FRESH"
        out.append({
            "pipeline": pipeline, "owner": owner, "status": status,
            "lag_min": lag, "sla_min": sla, "interval_min": interval, "missed_runs": missed,
            "last_success_ts": last_success[1]["ts"] if last_success else None,
            "latest_rows": latest_rows, "median_prior_rows": median_prior,
            "silent_failure": silent, "volume_anomaly": anomaly, "clock_skew": clock_skew,
            "downstream": downstream,
        })
    order = {"FAILED": 0, "STALE": 1, "NEVER RAN": 2, "UNKNOWN": 3, "AT RISK": 4, "FRESH": 5}
    return sorted(out, key=lambda h: (order[h["status"]], -(h["lag_min"] or -1), h["pipeline"]))


@app.get("/health")
def health():
    return {"ok": True, "app": "FreshPipe", "version": "0.1.0", "llm_calls": 0}


@app.post("/runs")
def add_runs(runs: list[RunIn]):
    stored = 0
    with conn() as c:
        for r in runs:
            if not r.pipeline.strip():
                continue  # bad row skipped, never guessed
            c.execute(
                "INSERT INTO runs(id,pipeline,owner,interval_min,sla_min,ts,status,rows_written,downstream) VALUES(?,?,?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, r.pipeline.strip(), r.owner, r.interval_min, r.sla_min, r.ts,
                 map_status(r.status), r.rows_written, ";".join(r.downstream)))
            stored += 1
    return {"stored": stored, "skipped": len(runs) - stored}


@app.get("/summary")
def summary(now: str | None = None):
    when = parse_ts(now) if now else datetime.now(timezone.utc)
    if when is None:
        raise HTTPException(422, "now must be an ISO timestamp")
    with conn() as c:
        rows = [dict(r) for r in c.execute("SELECT * FROM runs").fetchall()]
    health_list = evaluate(rows, when)
    return {"now": when.isoformat(), "pipelines": health_list,
            "downstream_impact": [{"pipeline": h["pipeline"], "status": h["status"], "consumers": h["downstream"]}
                                   for h in health_list if h["status"] in ("STALE", "FAILED")]}


@app.delete("/runs")
def clear_runs():
    with conn() as c:
        c.execute("DELETE FROM runs")
    return {"cleared": True}
