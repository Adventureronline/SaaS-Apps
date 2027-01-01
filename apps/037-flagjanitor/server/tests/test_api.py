import os, sys
os.environ["SQLITE_PATH"] = "/tmp/flagjanitor-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
NOW = "2027-01-01T12:00:00Z"
OLD = {"key": "old", "kind": "temporary", "createdAt": "2025-12-01T00:00:00Z",
       "lastEvaluatedAt": "2026-03-01T00:00:00Z", "owner": ""}


def analyze(flags):
    r = client.post("/analyze", json={"flags": flags, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


def test_health():
    assert client.get("/health").json()["app"] == "flagjanitor"


def test_cleanup_ready_score():
    out = analyze([OLD])
    assert out["results"][0]["category"] == "cleanup-ready"
    assert out["results"][0]["score"] == 100


def test_permanent_never_stale():
    out = analyze([{**OLD, "kind": "permanent"}])
    assert out["results"][0]["category"] == "keep"
    assert out["results"][0]["score"] == 0


def test_unknown_last_evaluated_never_cleanup():
    out = analyze([{**OLD, "lastEvaluatedAt": None}])
    assert out["results"][0]["category"] == "unknown"
    assert out["results"][0]["score"] is None


def test_archived_excluded_and_sample_excluded():
    out = analyze([{**OLD, "archived": True}, {**OLD, "key": "s", "sample": True}])
    assert out["total"] == 1
    assert out["counts"]["archived"] == 1


def test_secret_field_and_value_rejected():
    assert client.post("/analyze", json={"flags": [{**OLD, "sdk_key": "x"}]}).status_code == 422
    assert client.post("/analyze", json={"flags": [{**OLD, "owner": "sk-abcdefgh12345678"}]}).status_code == 422
    assert client.post("/analyze", json={"flags": [{**OLD, "kind": "bogus"}]}).status_code == 422
