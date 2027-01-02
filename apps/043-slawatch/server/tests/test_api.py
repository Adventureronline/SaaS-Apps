from fastapi.testclient import TestClient
from app.main import app, business_minutes
from datetime import datetime, timezone

client = TestClient(app)
NOW = "2027-01-04T17:00:00+00:00"  # Monday


def analyze(tickets):
    r = client.post("/analyze", json={"tickets": tickets, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


def test_health():
    assert client.get("/health").json()["app"] == "slawatch"


def test_business_minutes():
    a = datetime(2027, 1, 4, 8, tzinfo=timezone.utc)
    b = datetime(2027, 1, 4, 18, tzinfo=timezone.utc)
    assert business_minutes(a, b) == 480


def test_unknown_never_met_and_cancelled_excluded():
    out = analyze([
        {"key": "A", "priority": "P1", "status": "resolved"},  # no timestamps
        {"key": "B", "priority": "P1", "status": "cancelled",
         "created_at": "2026-01-05T09:00:00+00:00"},
    ])
    assert out["unknown"] == 1 and out["excluded"] == 1
    assert out["attainment_pct"] is None and out["attainment_denominator"] == 0


def test_paused_clock_frozen():
    out = analyze([{"key": "P", "priority": "P1", "status": "paused",
                    "created_at": "2027-01-04T09:00:00+00:00",
                    "first_response_at": "2027-01-04T09:30:00+00:00",
                    "pause_started_at": "2027-01-04T10:00:00+00:00"}])
    assert out["breach"] == 0


def test_breach_and_attainment():
    out = analyze([
        {"key": "M", "priority": "P2", "status": "resolved",
         "created_at": "2027-01-04T09:00:00+00:00",
         "first_response_at": "2027-01-04T10:00:00+00:00",
         "resolved_at": "2027-01-04T12:00:00+00:00"},
        {"key": "X", "priority": "P1", "status": "open",
         "created_at": "2027-01-04T09:00:00+00:00"},
    ])
    assert out["breach"] == 1 and out["attainment_pct"] == 100.0


def test_sample_excluded_and_secrets_rejected():
    out = analyze([{"key": "S", "priority": "P1", "status": "open", "sample": True,
                    "created_at": "2027-01-04T09:00:00+00:00"}])
    assert out["total"] == 0
    r = client.post("/analyze", json={"tickets": [{"key": "ghp_123456789012345678901234"}]})
    assert r.status_code == 422
    r = client.post("/analyze", json={"tickets": [{"key": "A", "api_key": "x"}]})
    assert r.status_code == 422
    r = client.post("/analyze", json={"tickets": [{"key": "A", "priority": "P9"}]})
    assert r.status_code == 422
