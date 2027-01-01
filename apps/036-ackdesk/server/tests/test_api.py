import os, sys
os.environ["SQLITE_PATH"] = "/tmp/ackdesk-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
BASE = {
    "today": "2027-01-01",
    "policies": [
        {"name": "Security Policy", "version": "1.0", "effective": "2026-01-01", "ack_due_days": 14},
        {"name": "Security Policy", "version": "2.0", "effective": "2026-12-01", "ack_due_days": 14},
    ],
    "people": [
        {"name": "Asha", "email": "asha@x.com", "team": "Eng", "manager": "Meera", "status": "active"},
        {"name": "Ben", "email": "ben@x.com", "team": "Eng", "manager": "Meera", "status": "active"},
        {"name": "Dan", "email": "dan@x.com", "status": "leaver"},
        {"name": "Erin", "email": "erin@x.com", "status": "unknown"},
    ],
    "acks": [
        {"person_key": "asha@x.com", "policy_name": "Security Policy", "version": "1.0", "acked_at": "2026-06-01"},
        {"person_key": "ben@x.com", "policy_name": "Security Policy", "version": "2.0", "acked_at": "2026-12-10"},
    ],
}


def test_health():
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["llm_calls"] == 0


def test_current_version_only_old_ack_stale():
    c = client.post("/coverage", json=BASE).json()["coverage"][0]
    assert c["version"] == "2.0" and c["compliant"] == 1 and c["stale"] == 1 and c["pct"] == 50.0
    assert c["due_date"] == "2026-12-15"


def test_leaver_excluded_unknown_flagged():
    c = client.post("/coverage", json=BASE).json()["coverage"][0]
    assert c["eligible"] == 2 and c["leavers_excluded"] == 1 and c["unknown_status"] == 1


def test_no_eligible_pct_unknown_not_zero():
    body = {**BASE, "people": [{"name": "Dan", "email": "dan@x.com", "status": "leaver"}], "acks": []}
    c = client.post("/coverage", json=body).json()["coverage"][0]
    assert c["pct"] is None and c["eligible"] == 0


def test_unknown_and_future_ack_date_not_compliant():
    body = {**BASE, "acks": [
        {"person_key": "asha@x.com", "policy_name": "Security Policy", "version": "2.0", "acked_at": None},
        {"person_key": "ben@x.com", "policy_name": "Security Policy", "version": "2.0", "acked_at": "2027-02-01"},
    ]}
    c = client.post("/coverage", json=body).json()["coverage"][0]
    assert c["compliant"] == 0 and c["unknown_date"] == 1 and c["future_date"] == 1


def test_sample_excluded():
    body = {**BASE, "people": BASE["people"] + [{"name": "Sample", "email": "s@x.com", "status": "active", "sample": True}]}
    c = client.post("/coverage", json=body).json()["coverage"][0]
    assert c["eligible"] == 2


def test_secret_field_and_value_rejected():
    assert client.post("/coverage", json={**BASE, "api_key": "x"}).status_code == 422
    bad = {**BASE, "people": [{"name": "sk-1234567890abcdef", "email": "a@x.com", "status": "active"}]}
    assert client.post("/coverage", json=bad).status_code == 422


def test_invalid_status_rejected():
    bad = {**BASE, "people": [{"name": "A", "email": "a@x.com", "status": "bogus"}]}
    assert client.post("/coverage", json=bad).status_code == 422
