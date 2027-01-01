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

def test_full_precision_and_future_excluded():
    entries = [entry(5, 0.004, quantity=1), entry(20, 999)]
    r = c.post("/analyze", json={"entries": entries, "today": "2027-01-10"})
    body = r.json()
    assert body["totalsByCurrency"] == {"USD": 0.004}
    assert body["futureDated"] == 1

def test_secret_value_and_nan_rejected():
    r = c.post("/analyze", json={"entries": [entry(1, 5, owner="sk-abcdefghijklmnop")], "today": "2027-01-10"})
    assert r.status_code == 422
    r = c.post("/analyze", content='{"entries":[{"date":"2027-01-01","provider":"AWS","service":"EC2","cost":NaN}],"today":"2027-01-10"}',
               headers={"content-type": "application/json"})
    assert r.status_code == 422

def test_budget_unknown_no_data_and_mismatch():
    b = {"provider": "AWS", "service": "", "monthlyLimit": 200, "currency": "USD", "alertPct": 80}
    r = c.post("/analyze", json={"entries": [], "today": "2027-01-10", "budgets": [b]})
    assert r.json()["budgets"][0]["status"] == "unknown"
    r = c.post("/analyze", json={"entries": [entry(5, 10, currency="EUR")], "today": "2027-01-10", "budgets": [b]})
    assert r.json()["budgets"][0]["currencyMismatch"] == ["EUR"]

def test_monthly_row_not_run_rated_and_stale_unknown():
    r = c.post("/analyze", json={"entries": [entry(1, 310, granularity="month")], "today": "2027-01-10"})
    assert r.json()["projections"][0]["projected"] == 310
    r = c.post("/analyze", json={"entries": [entry(d, 10) for d in range(1, 6)], "today": "2027-01-20"})
    p = r.json()["projections"][0]
    assert p["stale"] is True and p["projected"] is None and p["coveredDays"] == 5

def test_drop_to_zero_and_credit_baseline():
    entries = [entry(d, 10) for d in range(1, 11)]
    r = c.post("/analyze", json={"entries": entries, "today": "2027-01-14"})
    assert [a["kind"] for a in r.json()["anomalies"]] == ["drop-to-zero"]
    entries = entries + [entry(5, -50, chargeType="credit"), entry(11, 35)]
    r = c.post("/analyze", json={"entries": entries, "today": "2027-01-12"})
    spike = [a for a in r.json()["anomalies"] if a["date"] == "2027-01-11"][0]
    assert spike["baselineMedian"] == 10 and spike["ratio"] == 3.5
