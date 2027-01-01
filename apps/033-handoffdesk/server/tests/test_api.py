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
            "nextAction": "Fail over", "impact": "down", "mitigation": "fo", "escalation": "Priya", "runbook": "https://example.com/rb", "nextUpdateAt": "2027-01-01T13:00:00Z"}
    base.update(kw); return base

def test_health():
    r = c.get("/health"); assert r.status_code == 200 and r.json()["version"] == "0.2.0"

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
    assert r.json()["draft"]["expiredSilences"] == ["s1"] and r.json()["draft"]["expiringSilences"] == []
    assert any("already expired" in f["reason"] for f in r.json()["flags"])

def test_key_fields_rejected():
    r = c.post("/analyze", json={"items": [item(api_key="sk-secret")]})
    assert r.status_code == 422

def test_version_020():
    assert c.get("/health").json()["version"] == "0.2.0"

def test_invalid_severity_status_kind_rejected():
    for kw in ({"severity": "banana"}, {"status": "weird"}, {"kind": "banana"}, {"severity": "high"}):
        r = c.post("/analyze", json={"items": [item(**kw)]})
        assert r.status_code == 422, kw

def test_unknown_due_not_listed_due_and_snooze_expiring():
    r = c.post("/analyze", json={"now": NOW, "items": [
        item(id="f1", kind="followup", severity="sev3", dueAt=None),
        item(id="a1", kind="alert", severity="sev4", snoozedUntil="2027-01-01T18:00:00Z"),
        item(id="s1", kind="silence", severity="sev4", expiresAt=None)]})
    d = r.json()["draft"]
    assert d["followUpsDue"] == [] and d["followUpsUnknownDue"] == ["f1"]
    assert d["expiringSilences"] == ["a1"] and d["unknownExpirySilences"] == ["s1"]

def test_sev3_gaps_and_hot_fields_and_scheduled_change():
    r = c.post("/analyze", json={"now": NOW, "items": [
        item(id="a", severity="sev3", owner="", nextAction=""),
        item(id="b", impact="", mitigation="", escalation="", runbook="", nextUpdateAt="2027-01-01T11:00:00Z"),
        item(id="c", kind="change", severity="sev3", scheduledAt="2027-01-01T18:00:00Z", owner="")]})
    reasons = " | ".join(f["reason"] for f in r.json()["flags"])
    for needle in ("SEV3 open with no owner", "impact", "mitigation", "escalation", "runbook",
                   "next update is overdue", "Scheduled change"):
        assert needle in reasons, needle
    assert r.json()["draft"]["scheduledChanges"] == ["c"]

def test_postgres_placeholder_dialect(monkeypatch):
    from app import db
    monkeypatch.setattr(db, "DATABASE_URL", "postgresql://u:p@host/db")
    assert db.is_postgres() and db.placeholder() == "%s"
    monkeypatch.setattr(db, "DATABASE_URL", "")
    assert not db.is_postgres() and db.placeholder() == "?"
