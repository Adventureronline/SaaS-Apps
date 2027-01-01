import os, sys
os.environ["SQLITE_PATH"] = "/tmp/costwatcher-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient
from app.main import app

c = TestClient(app)
def entry(day, cost, **kw):
    return {"date": f"2027-01-{day:02d}", "provider": "AWS", "service": "EC2", "quantity": 10,
            "unit": "hours", "cost": cost, "currency": "USD", "owner": "a", "tag": "prod", **kw}

def test_health_zero_calls():
    r = c.get("/health"); assert r.status_code == 200 and r.json()["llm_calls"] == 0

def test_anomaly_and_projection_hand_checked():
    entries = [entry(d, 10) for d in range(1, 11)] + [entry(11, 35)]
    r = c.post("/analyze", json={"entries": entries, "budgets": [], "today": "2027-01-11"})
    assert r.status_code == 200
    body = r.json()
    assert body["anomalies"][0]["ratio"] == 3.5 and body["anomalies"][0]["excess"] == 25
    p = body["projections"][0]
    assert p["monthToDate"] == 135 and p["coveredDays"] == 11

def test_projection_partial_month():
    r = c.post("/analyze", json={"entries": [entry(d, 10) for d in range(1, 11)], "today": "2027-01-10"})
    assert r.json()["projections"][0]["projected"] == 310

def test_sample_excluded_and_budget_projected_over():
    entries = [entry(d, 10) for d in range(1, 11)] + [entry(5, 9999, sample=True)]
    r = c.post("/analyze", json={"entries": entries, "today": "2027-01-10",
        "budgets": [{"provider": "AWS", "service": "", "monthlyLimit": 200, "currency": "USD", "alertPct": 80}]})
    body = r.json()
    assert body["totalsByCurrency"] == {"USD": 100}
    assert body["budgets"][0]["status"] == "projected-over"

def test_key_fields_rejected():
    r = c.post("/analyze", json={"entries": [{**entry(1, 5), "api_key": "sk-x"}], "today": "2027-01-10"})
    assert r.status_code == 422

def test_no_data_projection_unknown_not_zero():
    r = c.post("/analyze", json={"entries": [entry(20, 50)], "today": "2027-01-10"})
    p = r.json()["projections"][0]
    assert p["projected"] is None and p["futureDated"] == 1
