import os, sys
os.environ["SQLITE_PATH"] = "/tmp/renewaldeck-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
BASE = {"id": "x1", "counterparty": "Acme", "type": "SaaS", "startDate": "2026-02-01",
        "endDate": "2027-03-02", "noticeDays": 60, "autoRenew": True, "autoRenewTermMonths": 12,
        "annualValue": 12000, "currency": "USD", "upliftCapPct": 5, "status": "active"}


def analyze(contracts, today="2027-01-01"):
    r = client.post("/analyze", json={"contracts": contracts, "today": today})
    assert r.status_code == 200, r.text
    return r.json()


def test_health():
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["llm_calls"] == 0


def test_deadline_and_decide_now():
    out = analyze([BASE])
    assert out["contracts"][0]["decisionDeadline"] == "2027-01-01"
    assert out["contracts"][0]["state"] == "decide-now"
    assert out["exposureByCurrency"] == {"USD": 12000}


def test_terminated_inverse_never_alerts_or_exposure():
    out = analyze([{**BASE, "status": "terminated", "endDate": "2027-01-10"}])
    assert out["contracts"][0]["state"] == "terminated"
    assert out["alerts"] == 0 and out["exposureByCurrency"] == {}


def test_unknown_notice_is_unknown_not_safe():
    out = analyze([{**BASE, "noticeDays": None}])
    assert out["contracts"][0]["state"] == "unknown"
    assert out["contracts"][0]["decisionDeadline"] is None


def test_uplift_breach_ok_unknown():
    assert analyze([{**BASE, "proposedAnnualValue": 13800}])["contracts"][0]["uplift"]["verdict"] == "breach"
    assert analyze([{**BASE, "proposedAnnualValue": 12600}])["contracts"][0]["uplift"]["verdict"] == "ok"
    assert analyze([BASE])["contracts"][0]["uplift"]["verdict"] == "unknown"


def test_sample_excluded_and_unknown_exposure_counted():
    out = analyze([BASE, {**BASE, "id": "s", "sample": True}, {**BASE, "id": "u", "annualValue": None}])
    assert out["sampleExcluded"] == 1
    assert out["unknownExposureCount"] == 1
    assert out["exposureByCurrency"] == {"USD": 12000}


def test_secret_field_and_value_rejected_422():
    assert client.post("/analyze", json={"contracts": [{**BASE, "api_key": "x"}], "today": "2027-01-01"}).status_code == 422
    assert client.post("/analyze", json={"contracts": [{**BASE, "notes": "sk-1234567890abcdef"}], "today": "2027-01-01"}).status_code == 422


def test_negative_notice_and_bad_dates_422():
    assert client.post("/analyze", json={"contracts": [{**BASE, "noticeDays": -1}], "today": "2027-01-01"}).status_code == 422
    assert client.post("/analyze", json={"contracts": [{**BASE, "endDate": "2026-01-01"}], "today": "2027-01-01"}).status_code == 422
