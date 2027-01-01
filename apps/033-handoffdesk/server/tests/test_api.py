import os
os.environ["SQLITE_PATH"] = "/tmp/handoffdesk-test.db"
if os.path.exists("/tmp/handoffdesk-test.db"):
    os.remove("/tmp/handoffdesk-test.db")
from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)
NOW = "2027-01-01T12:00:00Z"
def item(**kw):
    base = {"id": "x1", "kind": "incident", "title": "DB down", "severity": "sev1",
            "status": "open", "startedAt": "2027-01-01T10:00:00Z", "owner": "Sam",
            "nextAction": "Fail over"}
    base.update(kw); return base

def test_health():
    r = c.get("/health"); assert r.status_code == 200 and r.json()["version"] == "0.1.0"

def test_sev1_gaps_critical_resolved_clean():
    r = c.post("/analyze", json={"now": NOW, "items": [item(nextAction="", owner="")]})
    assert r.json()["metrics"]["criticalFlags"] == 2
    r2 = c.post("/analyze", json={"now": NOW, "items": [item(status="resolved", nextAction="", owner="")]})
    assert r2.json()["flags"] == []

def test_unknown_flagged_not_guessed():
    r = c.post("/analyze", json={"now": NOW, "items": [item(severity="unknown", status="unknown")]})
    reasons = [f["reason"] for f in r.json()["flags"]]
    assert any("Severity unknown" in x for x in reasons)

def test_sample_excluded_metrics_null():
    r = c.post("/analyze", json={"now": NOW, "items": [item(sample=True, nextAction="", owner="")]})
    assert r.json()["metrics"] is None and r.json()["flags"] == []

def test_expired_silence_and_draft():
    r = c.post("/analyze", json={"now": NOW, "items": [
        item(id="s1", kind="silence", severity="sev4", expiresAt="2027-01-01T11:00:00Z"),
        item(id="s2", kind="silence", severity="sev4", expiresAt="2027-01-03T11:00:00Z")]})
    assert r.json()["draft"]["expiringSilences"] == ["s1"]
    assert any("already expired" in f["reason"] for f in r.json()["flags"])

def test_key_fields_rejected():
    r = c.post("/analyze", json={"items": [item(api_key="sk-secret")]})
    assert r.status_code == 422
