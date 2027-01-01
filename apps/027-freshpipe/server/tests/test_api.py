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
    assert r == {"stored": 1, "skipped": 1}
    assert c.post("/runs", json=[run(rows_written=-5)]).status_code == 422
