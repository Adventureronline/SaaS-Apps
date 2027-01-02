from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
NOW = "2027-01-02T10:00:00Z"


def analyze(items, **kw):
    r = client.post("/analyze", json={"now": NOW, "releases": [
        {"name": "App", "version": "v1", "items": items, **kw}]})
    assert r.status_code == 200, r.text
    return r.json()["results"][0]


def test_health():
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["app"] == "readinessdeck"


def test_all_pass_go():
    out = analyze([{"title": "Tests", "critical": True, "status": "pass",
                    "evidenceUrl": "https://ci.example/1"}])
    assert out["verdict"] == "GO" and out["readiness"] == 100


def test_critical_fail_nogo():
    out = analyze([{"title": "Tests", "critical": True, "status": "fail"},
                   {"title": "Docs", "status": "pass"}])
    assert out["verdict"] == "NO-GO" and out["readiness"] == 50


def test_unknown_never_ready():
    out = analyze([{"title": "Security", "critical": True, "status": "unknown"}])
    assert out["verdict"] == "INSUFFICIENT EVIDENCE" and out["readiness"] == 0


def test_empty_readiness_null():
    out = analyze([])
    assert out["readiness"] is None and out["verdict"] == "INSUFFICIENT EVIDENCE"


def test_valid_waiver_inverse_go():
    out = analyze([{"title": "Rollback", "critical": True, "status": "waived",
                    "waiverReason": "flag-off", "waiverApprover": "rm"}])
    assert out["verdict"] == "GO"


def test_invalid_waiver_blocks():
    out = analyze([{"title": "Rollback", "status": "waived", "waiverReason": "flag-off"}])
    assert out["verdict"] == "INSUFFICIENT EVIDENCE"
    assert "approver" in out["blockers"][0]


def test_expired_evidence():
    out = analyze([{"title": "Tests", "status": "pass",
                    "evidenceExpiresAt": "2027-01-01T00:00:00Z"}])
    assert out["verdict"] == "INSUFFICIENT EVIDENCE"
    assert "expired" in out["blockers"][0]


def test_sample_excluded_and_secrets_rejected():
    r = client.post("/analyze", json={"now": NOW, "releases": [
        {"name": "S", "sample": True, "items": [{"title": "T", "status": "fail"}]}]})
    assert r.json()["total"] == 0
    r = client.post("/analyze", json={"releases": [{"name": "A", "items": [
        {"title": "T", "status": "pass", "evidenceUrl": "javascript:alert(1)"}]}]})
    assert r.status_code == 422
    r = client.post("/analyze", json={"releases": [{"name": "A", "items": [
        {"title": "sk-abcdefgh1234", "status": "pass"}]}]})
    assert r.status_code == 422
    r = client.post("/analyze", json={"releases": [{"name": "A", "items": [
        {"title": "T", "status": "pass", "api_key": "x"}]}]})
    assert r.status_code == 422
