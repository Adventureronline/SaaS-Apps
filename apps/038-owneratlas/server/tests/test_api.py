import os, sys
os.environ["SQLITE_PATH"] = "/tmp/owneratlas-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
NOW = "2027-01-01T12:00:00Z"
GOOD = {"name": "api", "ownerTeam": "payments", "ownerPerson": "priya",
        "ownerStatus": "active", "oncall": "pay-oncall", "tier": "critical",
        "lifecycle": "active", "repo": "https://example.com/r",
        "runbook": "https://example.com/rb", "dashboard": "https://example.com/d",
        "lastReviewedAt": "2026-12-15T00:00:00Z"}


def analyze(services):
    r = client.post("/analyze", json={"services": services, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


def test_health():
    assert client.get("/health").json()["app"] == "owneratlas"


def test_covered_and_coverage():
    out = analyze([GOOD])
    assert out["results"][0]["category"] == "covered"
    assert out["results"][0]["score"] == 100
    assert out["coverage"] == 100


def test_orphan_and_owner_left():
    out = analyze([{**GOOD, "ownerTeam": "", "ownerPerson": ""},
                   {**GOOD, "name": "gone", "ownerTeam": "", "ownerStatus": "left"}])
    assert [r["category"] for r in out["results"]] == ["orphan", "orphan"]
    assert out["coverage"] == 0


def test_deprecated_inverse_and_unknown_tier():
    out = analyze([{**GOOD, "lifecycle": "deprecated", "ownerTeam": "", "ownerPerson": ""},
                   {**GOOD, "name": "mystery", "tier": "unknown"}])
    assert out["results"][0]["category"] == "deprecated"
    assert out["results"][0]["score"] is None
    assert out["results"][1]["category"] == "unknown"
    assert out["results"][1]["score"] is None
    assert out["eligible"] == 1 and out["coverage"] == 0


def test_all_deprecated_coverage_unknown_not_zero():
    out = analyze([{**GOOD, "lifecycle": "deprecated"}])
    assert out["coverage"] is None


def test_sample_excluded_and_spok():
    svcs = [{**GOOD, "name": n} for n in ("a", "b", "c")]
    svcs.append({**GOOD, "name": "s", "sample": True})
    out = analyze(svcs)
    assert out["total"] == 3
    assert out["singlePointOfKnowledge"] == [{"person": "priya", "services": ["a", "b", "c"]}]


def test_secret_and_unsafe_link_and_bad_enum_rejected():
    assert client.post("/analyze", json={"services": [{**GOOD, "api_key": "x"}]}).status_code == 422
    assert client.post("/analyze", json={"services": [{**GOOD, "ownerPerson": "sk-abcdefgh12345678"}]}).status_code == 422
    assert client.post("/analyze", json={"services": [{**GOOD, "repo": "javascript:alert(1)"}]}).status_code == 422
    assert client.post("/analyze", json={"services": [{**GOOD, "tier": "bogus"}]}).status_code == 422
