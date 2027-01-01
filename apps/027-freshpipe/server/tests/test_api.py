import os
os.environ.setdefault("SQLITE_PATH", "/tmp/freshpipe-test.db")
if os.path.exists("/tmp/freshpipe-test.db"):
    os.remove("/tmp/freshpipe-test.db")
from fastapi.testclient import TestClient
from app.main import app, evaluate, parse_ts

c = TestClient(app)
NOW = "2027-01-01T12:00:00Z"


def run(**kw):
    base = {"pipeline": "pipe", "owner": "team", "interval_min": 60, "sla_min": 240,
            "ts": "2027-01-01T11:30:00Z", "status": "success", "rows_written": 1000, "downstream": ["dash"]}
    return {**base, **kw}


def summary_one(runs):
    c.delete("/runs")
    assert c.post("/runs", json=runs).status_code == 200
    return c.get("/summary", params={"now": NOW}).json()["pipelines"][0]


def test_health_zero_llm():
    r = c.get("/health").json()
    assert r["ok"] and r["llm_calls"] == 0


def test_boundaries_75_and_100():
    assert summary_one([run(ts="2027-01-01T09:00:00Z")])["status"] == "FRESH"      # lag 180 = 75% of 240
    assert summary_one([run(ts="2027-01-01T08:59:00Z")])["status"] == "AT RISK"
    assert summary_one([run(ts="2027-01-01T08:00:00Z")])["status"] == "AT RISK"    # lag 240 = 100%
    h = summary_one([run(ts="2027-01-01T07:59:00Z")])
    assert h["status"] == "STALE" and h["lag_min"] == 241 and h["missed_runs"] == 4


def test_missing_ts_unknown_never_fresh():
    h = summary_one([run(ts="")])
    assert h["status"] == "UNKNOWN" and h["lag_min"] is None
    h = summary_one([run(ts="garbage")])
    assert h["status"] == "UNKNOWN"


def test_future_ts_clock_skew():
    h = summary_one([run(ts="2027-01-01T14:00:00Z")])
    assert h["status"] == "UNKNOWN" and h["clock_skew"] is True and h["lag_min"] is None


def test_failed_latest_and_never_ran_and_silent():
    h = summary_one([run(ts="2027-01-01T11:15:00Z"), run(ts="2027-01-01T11:55:00Z", status="failed", rows_written=None)])
    assert h["status"] == "FAILED" and h["lag_min"] == 45
    assert summary_one([run(status="failed", rows_written=None)])["status"] == "NEVER RAN"
    h = summary_one([run(ts="2027-01-01T07:00:00Z", rows_written=900),
                     run(ts="2027-01-01T08:00:00Z", rows_written=1100),
                     run(ts="2027-01-01T11:30:00Z", rows_written=0)])
    assert h["silent_failure"] is True and h["median_prior_rows"] == 1000


def test_bad_rows_skipped_and_negative_rows_rejected():
    c.delete("/runs")
    r = c.post("/runs", json=[run(), run(pipeline="  ")]).json()
    assert r == {"stored": 1, "updated": 0, "skipped": 1}
    assert c.post("/runs", json=[run(rows_written=-5)]).status_code == 422


# ---------- advance v0.2.0 ----------
from app.main import validate_github_repo, map_github_runs, parse_import_payload


def test_version_and_running_not_never_ran():
    assert c.get("/health").json()["version"] == "0.2.0"
    assert summary_one([run(status="running", rows_written=None)])["status"] == "RUNNING"
    assert summary_one([run(status="cancelled", rows_written=None)])["status"] == "UNKNOWN"
    assert summary_one([run(status="failed", rows_written=None)])["status"] == "NEVER RAN"


def test_config_from_latest_timestamp_and_epoch():
    h = summary_one([run(ts="2027-01-01T11:30:00Z", sla_min=20, owner="new"),
                     run(ts="2027-01-01T02:00:00Z", sla_min=100000, owner="old")])
    assert h["sla_min"] == 20 and h["owner"] == "new" and h["status"] == "STALE"
    from datetime import datetime, timezone
    epoch = int(datetime(2027, 1, 1, 11, 30, tzinfo=timezone.utc).timestamp())
    h = summary_one([run(ts=str(epoch))])
    assert h["status"] == "FRESH" and h["lag_min"] == 30
    assert summary_one([run(ts="12345")])["status"] == "UNKNOWN"


def test_dedupe_reimport_and_edit_delete():
    c.delete("/runs")
    assert c.post("/runs", json=[run()]).json() == {"stored": 1, "updated": 0, "skipped": 0}
    assert c.post("/runs", json=[run(rows_written=250)]).json() == {"stored": 0, "updated": 1, "skipped": 0}
    h = c.get("/summary", params={"now": NOW}).json()["pipelines"][0]
    assert h["latest_rows"] == 250
    assert c.patch("/pipelines/pipe", json={"owner": "me", "sla_min": 20}).status_code == 200
    h = c.get("/summary", params={"now": NOW}).json()["pipelines"][0]
    assert h["owner"] == "me" and h["status"] == "STALE"
    assert c.patch("/pipelines/pipe", json={"sla_min": 0}).status_code == 422
    assert c.patch("/pipelines/nope", json={"owner": "x"}).status_code == 404
    rid = c.get("/backup").json()["runs"][0]["id"]
    assert c.delete(f"/runs/{rid}").status_code == 200
    assert c.delete(f"/runs/{rid}").status_code == 404
    c.post("/runs", json=[run(), run(pipeline="other")])
    assert c.delete("/pipelines/pipe").json()["deleted_runs"] == 1
    names = [p["pipeline"] for p in c.get("/summary", params={"now": NOW}).json()["pipelines"]]
    assert names == ["other"]


def test_native_dbt_airflow_import():
    c.delete("/runs")
    dbt = {"metadata": {"generated_at": "2027-01-01T11:50:00Z"}, "results": [
        {"unique_id": "model.shop.orders", "status": "success", "execution_time": 42.5,
         "timing": [{"name": "execute", "started_at": "2027-01-01T11:29:10Z", "completed_at": "2027-01-01T11:30:00Z"}],
         "adapter_response": {"rows_affected": 12040}},
        {"unique_id": "model.shop.billing", "status": "error", "execution_time": 10,
         "timing": [{"name": "execute", "started_at": "2027-01-01T11:55:00Z", "completed_at": "2027-01-01T11:55:10Z"}]}]}
    r = c.post("/import", json=dbt).json()
    assert r == {"format": "dbt", "sample": False, "stored": 2, "updated": 0, "skipped": 0}
    assert c.post("/import", json=dbt).json()["updated"] == 2  # dedupe, inverse
    c.patch("/pipelines/model.shop.orders", json={"sla_min": 240})
    by = {p["pipeline"]: p for p in c.get("/summary", params={"now": NOW}).json()["pipelines"]}
    assert by["model.shop.orders"]["status"] == "FRESH" and by["model.shop.orders"]["latest_rows"] == 12040
    assert by["model.shop.billing"]["status"] == "NEVER RAN"
    af = {"dag_runs": [{"dag_id": "orders_etl", "execution_date": "2027-01-01T10:00:00Z",
                        "start_date": "2027-01-01T10:01:00Z", "end_date": "2027-01-01T11:30:00Z", "state": "success"},
                       {"dag_id": "billing", "execution_date": "2027-01-01T11:00:00Z",
                        "start_date": "2027-01-01T11:01:00Z", "end_date": None, "state": "running"}]}
    r = c.post("/import", json=af).json()
    assert r["format"] == "airflow" and r["stored"] == 2
    by = {p["pipeline"]: p for p in c.get("/summary", params={"now": NOW}).json()["pipelines"]}
    assert by["billing"]["status"] == "RUNNING"


def test_backup_round_trip_and_secret_stripping():
    c.delete("/runs")
    c.post("/runs", json=[run(), run(pipeline="b", status="failed", rows_written=None, ts="")])
    backup = c.get("/backup").json()
    assert backup["kind"] == "freshpipe-backup" and backup["version"] == "0.2.0" and len(backup["runs"]) == 2
    before = c.get("/summary", params={"now": NOW}).json()["pipelines"]
    c.delete("/runs")
    assert c.post("/import", json=backup).json()["format"] == "backup"
    assert c.get("/summary", params={"now": NOW}).json()["pipelines"] == before
    hostile = {"kind": "freshpipe-backup", "sample": True, "runs": [
        {"pipeline": "p", "ts": "2027-01-01T11:55:00Z", "status": "success", "token": "SECRET-123"}]}
    r = c.post("/import", json=hostile).json()
    assert r["sample"] is True and r["stored"] == 1
    assert "SECRET-123" not in str(c.get("/backup").json())


def test_github_validation_and_mapping():
    assert validate_github_repo("acme/app")["url"] == \
        "https://api.github.com/repos/acme/app/actions/runs?per_page=50"
    for bad in ["https://github.com/acme/app", "acme/app?x=1", "../app", "acme/app/extra",
                "acme", "acme/app.git", "acme/a b", "acme/app@evil.com", ""]:
        assert validate_github_repo(bad) is None, bad
    payload = {"workflow_runs": [
        {"id": 1, "name": "CI", "status": "completed", "conclusion": "success",
         "created_at": "2027-01-01T11:20:00Z", "updated_at": "2027-01-01T11:30:00Z", "workflow_id": 10},
        {"id": 2, "name": "Nightly", "status": "in_progress", "conclusion": None,
         "created_at": "2027-01-01T11:54:00Z", "run_started_at": "2027-01-01T11:55:00Z", "workflow_id": 11},
        {"id": 3, "name": "Deploy", "status": "completed", "conclusion": "cancelled",
         "created_at": "2027-01-01T10:30:00Z", "updated_at": "2027-01-01T10:40:00Z", "workflow_id": 12}]}
    runs = map_github_runs(payload, "acme")
    assert [(r["pipeline"], r["status"], r["sla_min"]) for r in runs] == [
        ("CI", "success", None), ("Nightly", "running", None), ("Deploy", "unknown", None)]
    c.delete("/runs")
    assert c.post("/import", json=payload).json()["format"] == "github-actions"
    by = {p["pipeline"]: p for p in c.get("/summary", params={"now": NOW}).json()["pipelines"]}
    assert by["CI"]["status"] == "UNKNOWN" and by["CI"]["lag_min"] == 30  # no SLA guessed, never fresh
    assert by["Nightly"]["status"] == "RUNNING"
