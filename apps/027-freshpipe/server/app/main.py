"""FreshPipe API — mirrors the app's freshness maths. Zero LLM calls.
Honesty rules match the client: missing/unparseable timestamp = UNKNOWN (never
fresh); future timestamp = clock-skew, excluded from lag; no success ever =
NEVER RAN (run in progress = RUNNING, unknown-status only = UNKNOWN); latest
run failed = FAILED with lag still shown. v0.2.0: native dbt/Airflow/GitHub
import shapes, dedupe/upsert, edit/delete, raw-run backup export/restore."""
import re, statistics, uuid
from datetime import datetime, timedelta, timezone
from fastapi import Body, FastAPI, HTTPException
from pydantic import BaseModel, Field
from .db import conn, init

VERSION = "0.2.0"
app = FastAPI(title="FreshPipe API", version=VERSION)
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
    if s in {"failed", "failure", "error", "errored", "upstream_failed", "fail", "timed_out", "startup_failure", "action_required"}:
        return "failed"
    if s in {"running", "in_progress", "queued", "started", "waiting", "pending", "requested"}:
        return "running"
    # cancelled/skipped/warn/neutral stay unknown — never success or failure
    return "unknown"


def parse_ts(ts):
    if ts is None or ts == "":
        return None
    # Epoch timestamps: pure numbers are seconds (>=1e9) or ms (>=1e12).
    if isinstance(ts, (int, float)) or re.fullmatch(r"-?\d+(\.\d+)?", str(ts).strip()):
        n = float(ts)
        if n >= 1e12:
            return datetime.fromtimestamp(n / 1000, tz=timezone.utc)
        if n >= 1e9:
            return datetime.fromtimestamp(n, tz=timezone.utc)
        return None  # implausible epoch — unknown, never guessed
    try:
        d = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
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
        # Config from the LATEST-timestamp row carrying it, never row order.
        cfg = [r for _, r in sorted(dated, key=lambda x: x[0], reverse=True)] + [r for r in rs if parse_ts(r["ts"]) is None]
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
        running = bool(last_run and last_run[1]["status"] == "running")
        if not past:
            status = "UNKNOWN"
        elif not last_success and running:
            status = "RUNNING"
        elif not last_success and not any(r["status"] == "failed" for _, r in past):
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
            "silent_failure": silent, "volume_anomaly": anomaly, "clock_skew": clock_skew, "running": running,
            "downstream": downstream,
        })
    order = {"FAILED": 0, "STALE": 1, "NEVER RAN": 2, "RUNNING": 3, "UNKNOWN": 4, "AT RISK": 5, "FRESH": 6}
    return sorted(out, key=lambda h: (order[h["status"]], -(h["lag_min"] or -1), h["pipeline"]))


@app.get("/health")
def health():
    return {"ok": True, "app": "FreshPipe", "version": VERSION, "llm_calls": 0}


@app.post("/runs")
def add_runs(runs: list[RunIn]):
    payload = [{"pipeline": r.pipeline, "owner": r.owner, "interval_min": r.interval_min,
                "sla_min": r.sla_min, "ts": r.ts, "status": r.status,
                "rows_written": r.rows_written, "downstream": r.downstream} for r in runs]
    with conn() as c:
        added, updated, skipped = upsert_runs(c, payload)
    return {"stored": added, "updated": updated, "skipped": skipped}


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

# ---------- dedupe / native import / backup / edit / delete ----------
def _key(pipeline: str, ts: str, status: str):
    t = parse_ts(ts)
    return (pipeline.strip(), t.isoformat() if t else str(ts).strip(), status)


def upsert_runs(c, runs: list[dict]) -> tuple[int, int, int]:
    """Insert runs, upserting on pipeline+timestamp+status (re-import dedupes).
    Empty incoming config never erases known config."""
    existing = {_key(r["pipeline"], r["ts"], r["status"]): dict(r)
                for r in c.execute("SELECT * FROM runs").fetchall()}
    added = updated = skipped = 0
    for r in runs:
        if not str(r.get("pipeline") or "").strip():
            skipped += 1
            continue
        status = map_status(str(r.get("status") or "unknown"))
        k = _key(r["pipeline"], str(r.get("ts") or ""), status)
        prev = existing.get(k)
        row = {
            "pipeline": r["pipeline"].strip(),
            "owner": r.get("owner") or (prev["owner"] if prev else ""),
            "interval_min": r.get("interval_min") if r.get("interval_min") is not None else (prev["interval_min"] if prev else None),
            "sla_min": r.get("sla_min") if r.get("sla_min") is not None else (prev["sla_min"] if prev else None),
            "ts": str(r.get("ts") or ""), "status": status,
            "rows_written": r.get("rows_written") if r.get("rows_written") is not None else (prev["rows_written"] if prev else None),
            "downstream": ";".join(r.get("downstream") or []) or (prev["downstream"] if prev else ""),
        }
        if prev:
            c.execute("UPDATE runs SET owner=?,interval_min=?,sla_min=?,rows_written=?,downstream=? WHERE id=?",
                      (row["owner"], row["interval_min"], row["sla_min"], row["rows_written"], row["downstream"], prev["id"]))
            updated += 1
        else:
            rid = str(r.get("id") or uuid.uuid4().hex)
            c.execute("INSERT INTO runs(id,pipeline,owner,interval_min,sla_min,ts,status,rows_written,downstream) VALUES(?,?,?,?,?,?,?,?,?)",
                      (rid, row["pipeline"], row["owner"], row["interval_min"], row["sla_min"], row["ts"], status, row["rows_written"], row["downstream"]))
            existing[k] = {**row, "id": rid}
            added += 1
    return added, updated, skipped


def _num(v):
    try:
        n = float(v)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def parse_import_payload(d) -> tuple[list[dict], int, str, bool]:
    """Native shapes mirroring the client: dbt run_results, Airflow dag_runs,
    GitHub workflow_runs, FreshPipe backup, generic {runs:[...]} / list."""
    if isinstance(d, list):
        objs, fmt = d, "json"
    elif isinstance(d, dict) and d.get("kind") == "freshpipe-backup" and isinstance(d.get("runs"), list):
        runs, skipped = [], 0
        for r in d["runs"]:  # whitelist only — extra keys (secrets) dropped
            if not isinstance(r, dict) or not str(r.get("pipeline") or "").strip():
                skipped += 1
                continue
            runs.append({"id": str(r.get("id") or ""), "pipeline": str(r["pipeline"]).strip(),
                         "owner": str(r.get("owner") or ""), "interval_min": _num(r.get("intervalMin", r.get("interval_min"))),
                         "sla_min": _num(r.get("slaMin", r.get("sla_min"))), "ts": str(r.get("ts") or ""),
                         "status": r.get("status"), "rows_written": r.get("rows", r.get("rows_written")),
                         "downstream": [str(x) for x in r.get("downstream") or []]})
        return runs, skipped, "backup", d.get("sample") is True
    elif isinstance(d, dict) and isinstance(d.get("dag_runs"), list):
        runs, skipped = [], 0
        for r in d["dag_runs"]:
            if not isinstance(r, dict) or not str(r.get("dag_id") or "").strip():
                skipped += 1
                continue
            runs.append({"pipeline": str(r["dag_id"]).strip(), "owner": str(r.get("owner") or ""),
                         "interval_min": _num(r.get("interval_minutes")), "sla_min": _num(r.get("sla_minutes")),
                         "ts": str(r.get("end_date") or r.get("start_date") or r.get("execution_date") or r.get("logical_date") or ""),
                         "status": r.get("state") or r.get("status"), "rows_written": r.get("rows_written"), "downstream": []})
        return runs, skipped, "airflow", False
    elif isinstance(d, dict) and isinstance(d.get("workflow_runs"), list):
        runs = map_github_runs(d)
        return runs, len(d["workflow_runs"]) - len(runs), "github-actions", False
    elif isinstance(d, dict) and isinstance(d.get("results"), list) and any(
            isinstance(r, dict) and ("unique_id" in r or "timing" in r or "execution_time" in r) for r in d["results"]):
        gen = (d.get("metadata") or {}).get("generated_at") if isinstance(d.get("metadata"), dict) else d.get("generated_at")
        runs, skipped = [], 0
        for r in d["results"]:
            if not isinstance(r, dict) or not str(r.get("unique_id") or "").strip():
                skipped += 1
                continue
            timing = [t for t in r.get("timing") or [] if isinstance(t, dict)]
            completed = [parse_ts(t.get("completed_at")) for t in timing]
            completed = [t for t in completed if t]
            started = [parse_ts(t.get("started_at")) for t in timing]
            started = [t for t in started if t]
            exec_s = r.get("execution_time")
            if completed:
                ts = max(completed).isoformat()
            elif started and isinstance(exec_s, (int, float)) and exec_s >= 0:
                ts = (min(started) + timedelta(seconds=exec_s)).isoformat()
            elif started:
                ts = min(started).isoformat()
            else:
                ts = str(r.get("generated_at") or gen or "")
            adapter = r.get("adapter_response") if isinstance(r.get("adapter_response"), dict) else {}
            runs.append({"pipeline": str(r["unique_id"]).strip(), "owner": str(r.get("owner") or ""),
                         "interval_min": _num(r.get("interval_minutes")), "sla_min": _num(r.get("sla_minutes")),
                         "ts": ts, "status": r.get("status"),
                         "rows_written": adapter.get("rows_affected", r.get("rows_affected")), "downstream": []})
        return runs, skipped, "dbt", False
    elif isinstance(d, dict) and isinstance(d.get("runs") or d.get("results") or d.get("data"), list):
        objs, fmt = d.get("runs") or d.get("results") or d.get("data"), "json"
    else:
        raise HTTPException(422, "expected a run list, {runs:[...]}, dbt run_results, Airflow {dag_runs:[...]}, GitHub {workflow_runs:[...]} or a FreshPipe backup")
    runs, skipped = [], 0
    for r in objs:
        if not isinstance(r, dict) or not str(r.get("pipeline") or r.get("dag_id") or "").strip():
            skipped += 1
            continue
        runs.append({"pipeline": str(r.get("pipeline") or r.get("dag_id")).strip(), "owner": str(r.get("owner") or ""),
                     "interval_min": _num(r.get("interval_min", r.get("interval_minutes"))),
                     "sla_min": _num(r.get("sla_min", r.get("sla_minutes"))),
                     "ts": str(r.get("ts") or r.get("timestamp") or r.get("execution_date") or ""),
                     "status": r.get("status") or r.get("state"), "rows_written": r.get("rows_written", r.get("rows")),
                     "downstream": r.get("downstream") or []})
    return runs, skipped, fmt, False


_GH_RE = re.compile(r"^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/([A-Za-z0-9._-]{1,100})$")


def validate_github_repo(value: str):
    """Strict owner/repo — URL-like/injection input rejected (mirrors client)."""
    m = _GH_RE.match(str(value or "").strip())
    if not m or m.group(2) in (".", "..") or m.group(2).endswith(".git") or ".." in m.group(2):
        return None
    owner, repo = m.groups()
    return {"owner": owner, "repo": repo,
            "url": f"https://api.github.com/repos/{owner}/{repo}/actions/runs?per_page=50"}


def map_github_runs(payload, owner_hint: str = "") -> list[dict]:
    if not isinstance(payload, dict) or not isinstance(payload.get("workflow_runs"), list):
        return []
    runs = []
    for w in payload["workflow_runs"]:
        if not isinstance(w, dict):
            continue
        pipeline = str(w.get("name") or "").strip() or (f"workflow {w['workflow_id']}" if w.get("workflow_id") is not None else "")
        if not pipeline:
            continue
        status_raw = str(w.get("status") or "").lower()
        conclusion = str(w.get("conclusion") or "").lower()
        if status_raw not in ("completed", ""):
            status = map_status(status_raw)
        elif conclusion == "success":
            status = "success"
        else:
            status = map_status(conclusion)
        ts = (w.get("updated_at") if status_raw == "completed" else (w.get("run_started_at") or w.get("created_at"))) \
            or w.get("created_at") or w.get("updated_at") or ""
        repo_owner = ""
        if isinstance(w.get("repository"), dict) and isinstance(w["repository"].get("owner"), dict):
            repo_owner = str(w["repository"]["owner"].get("login") or "")
        runs.append({"id": f"gh-{w.get('id') or pipeline + '-' + str(ts)}", "pipeline": pipeline,
                     "owner": owner_hint or repo_owner, "interval_min": None, "sla_min": None,
                     "ts": str(ts), "status": status, "rows_written": None, "downstream": []})
    return runs


@app.post("/import")
def import_payload(payload=Body(...)):
    runs, skipped, fmt, sample = parse_import_payload(payload)
    with conn() as c:
        if fmt == "backup":  # restore replaces everything
            c.execute("DELETE FROM runs")
        added, updated, bad = upsert_runs(c, runs)
    return {"format": fmt, "sample": sample, "stored": added, "updated": updated, "skipped": skipped + bad}


@app.get("/backup")
def backup(sample: bool = False):
    with conn() as c:
        rows = [dict(r) for r in c.execute("SELECT * FROM runs").fetchall()]
    return {"app": "FreshPipe", "kind": "freshpipe-backup", "version": VERSION,
            "exported_at": datetime.now(timezone.utc).isoformat(), "sample": sample,
            "runs": [{"id": r["id"], "pipeline": r["pipeline"], "owner": r["owner"],
                      "intervalMin": r["interval_min"], "slaMin": r["sla_min"], "ts": r["ts"],
                      "status": r["status"], "rows": r["rows_written"],
                      "downstream": [d for d in (r["downstream"] or "").split(";") if d]} for r in rows]}


class PipelineCfg(BaseModel):
    owner: str | None = None
    sla_min: float | None = Field(default=None, gt=0)
    interval_min: float | None = Field(default=None, gt=0)
    clear_sla: bool = False
    clear_interval: bool = False


@app.patch("/pipelines/{pipeline}")
def edit_pipeline(pipeline: str, cfg: PipelineCfg):
    with conn() as c:
        rows = c.execute("SELECT id FROM runs WHERE pipeline=?", (pipeline,)).fetchall()
        if not rows:
            raise HTTPException(404, "pipeline not found")
        if cfg.owner is not None:
            c.execute("UPDATE runs SET owner=? WHERE pipeline=?", (cfg.owner.strip(), pipeline))
        if cfg.clear_sla:
            c.execute("UPDATE runs SET sla_min=NULL WHERE pipeline=?", (pipeline,))
        elif cfg.sla_min is not None:
            c.execute("UPDATE runs SET sla_min=? WHERE pipeline=?", (cfg.sla_min, pipeline))
        if cfg.clear_interval:
            c.execute("UPDATE runs SET interval_min=NULL WHERE pipeline=?", (pipeline,))
        elif cfg.interval_min is not None:
            c.execute("UPDATE runs SET interval_min=? WHERE pipeline=?", (cfg.interval_min, pipeline))
    return {"pipeline": pipeline, "updated_runs": len(rows)}


@app.delete("/pipelines/{pipeline}")
def delete_pipeline(pipeline: str):
    with conn() as c:
        n = len(c.execute("SELECT id FROM runs WHERE pipeline=?", (pipeline,)).fetchall())
        c.execute("DELETE FROM runs WHERE pipeline=?", (pipeline,))
    return {"pipeline": pipeline, "deleted_runs": n}


@app.delete("/runs/{run_id}")
def delete_run(run_id: str):
    with conn() as c:
        n = len(c.execute("SELECT id FROM runs WHERE id=?", (run_id,)).fetchall())
        c.execute("DELETE FROM runs WHERE id=?", (run_id,))
    if not n:
        raise HTTPException(404, "run not found")
    return {"deleted": run_id}
