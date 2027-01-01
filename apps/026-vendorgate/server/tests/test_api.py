import os
os.environ["SQLITE_PATH"] = "/tmp/vendorgate-test.db"
try:
    os.remove("/tmp/vendorgate-test.db")
except FileNotFoundError:
    pass
from datetime import date, timedelta
from fastapi.testclient import TestClient
from app.main import app, evaluate, Assessment

c = TestClient(app)
FUTURE = (date.today() + timedelta(days=200)).isoformat()
YESTERDAY = (date.today() - timedelta(days=1)).isoformat()
GOOD = dict(id="a1", vendor="Acme AI", product="Copilot", data_classes=["personal"],
            training="no", retention_days=14, subprocessors="Host EU",
            evidence_expiry=FUTURE, dpa="yes", region="EU", exit_plan="yes",
            human_review="yes", criticality="medium")


def test_health_zero_llm():
    assert c.get("/health").json() == {"ok": True, "service": "vendorgate", "llm_calls": 0}


def test_clean_approves_and_stores():
    r = c.post("/assessments", json=GOOD)
    assert r.status_code == 201 and r.json()["verdict"]["status"] == "APPROVE"
    assert c.get("/summary").json()["by_verdict"].get("APPROVE") == 1


def test_training_on_sensitive_blocks_public_inverse_does_not():
    assert evaluate(Assessment(**{**GOOD, "training": "yes"}))["status"] == "BLOCK"
    inv = {**GOOD, "training": "yes", "data_classes": ["public"], "dpa": "no"}
    assert evaluate(Assessment(**inv))["status"] == "APPROVE"


def test_unknown_never_passes():
    assert evaluate(Assessment(**{**GOOD, "training": "unknown"}))["status"] == "INSUFFICIENT EVIDENCE"
    assert evaluate(Assessment(**{**GOOD, "retention_days": None}))["status"] == "INSUFFICIENT EVIDENCE"
    assert evaluate(Assessment(**{**GOOD, "dpa": "unknown"}))["status"] == "INSUFFICIENT EVIDENCE"


def test_expired_yesterday_flagged_high_blocks():
    r = evaluate(Assessment(**{**GOOD, "evidence_expiry": YESTERDAY}))
    assert r["status"] == "APPROVE WITH CONDITIONS"
    assert any("expired 1 day" in x["text"] for x in r["reasons"])
    assert evaluate(Assessment(**{**GOOD, "evidence_expiry": YESTERDAY, "criticality": "high"}))["status"] == "BLOCK"


def test_invalid_payload_rejected():
    assert c.post("/assessments", json={**GOOD, "training": "maybe"}).status_code == 422
    assert c.post("/assessments", json={**GOOD, "retention_days": -1}).status_code == 422
