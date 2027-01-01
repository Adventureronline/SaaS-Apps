import os
os.environ["SQLITE_PATH"] = "/tmp/outputautopsy-test.db"
if os.path.exists("/tmp/outputautopsy-test.db"):
    os.remove("/tmp/outputautopsy-test.db")
from fastapi.testclient import TestClient
from app.main import app
from app.db import init

init()
c = TestClient(app)

def add(**kw):
    body = {"date":"2027-01-10","model":"m1","category":"hallucination","severity":"sev2","status":"open"}
    body.update(kw)
    r = c.post("/incidents", json=body)
    assert r.status_code == 200, r.text
    return r.json()["stored"]

def test_health_zero_llm_calls():
    r = c.get("/health")
    assert r.status_code == 200 and r.json()["llm_calls"] == 0

def test_repeat_aging_and_future():
    add(id="a", date="2027-01-05", severity="sev1")
    add(id="b", date="2027-01-12")
    add(id="future", date="2027-03-01", category="toxic")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert s["llm_calls"] == 0
    assert len(s["repeats"]) == 1 and s["repeats"][0]["count"] == 2
    assert s["analyses"]["a"]["age_days"] == 10
    assert s["analyses"]["a"]["open_critical"] is True
    assert s["analyses"]["future"]["future_dated"] is True
    assert s["analyses"]["future"]["age_days"] is None

def test_closed_without_fix_and_mttr():
    add(id="c1", date="2027-01-01", status="closed", category="format", severity="sev4",
        fix="", root_cause="r", regression_test="yes", resolved_date="2027-01-05")
    add(id="c2", date="2027-01-01", status="fixed", category="format", severity="sev4",
        fix="guardrail", root_cause="r", regression_test="no", resolved_date="2027-01-03")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert any("Closed without" in w for w in s["analyses"]["c1"]["warnings"])
    assert any("without a regression test" in w for w in s["analyses"]["c2"]["warnings"])
    assert s["mttr_days"] == 3 and s["mttr_count"] == 2

def test_unknown_never_guessed():
    add(id="u", category="weird", severity="banana", status="???")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert s["by_category"]["unknown"] >= 1
    assert s["by_severity"]["unknown"] >= 1

def test_key_field_rejected_never_stored():
    r = c.post("/incidents", json={"date":"2027-01-10","model":"m1","api_key":"sk-secret"})
    assert r.status_code == 422
    rows = c.get("/incidents").json()["incidents"]
    assert all("sk-secret" not in str(row) for row in rows)

def test_bad_date_rejected():
    r = c.post("/incidents", json={"date":"not-a-date","model":"m1"})
    assert r.status_code == 422
