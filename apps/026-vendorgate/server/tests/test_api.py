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
    assert c.get("/health").json() == {"ok": True, "service": "vendorgate", "version": "0.2.0", "llm_calls": 0}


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


def test_invalid_evidence_date_is_unknown_never_current():
    for bad in ("garbage", "2027-02-31", "2027-02-30", "31/12/2027", "20271201", ""):
        r = evaluate(Assessment(**{**GOOD, "evidence_expiry": bad}))
        assert r["status"] == "INSUFFICIENT EVIDENCE", bad
        assert not any(x["level"] == "pass" and "Evidence current" in x["text"] for x in r["reasons"]), bad


def test_reasons_for_every_no_unknown_and_empty_classes():
    r = evaluate(Assessment(**{**GOOD, "training": "yes", "data_classes": []}))
    assert r["status"] == "INSUFFICIENT EVIDENCE"
    assert any("cannot claim only public" in x["text"] for x in r["reasons"])
    assert not any(x["level"] == "pass" and "only public data is sent" in x["text"] for x in r["reasons"])
    for patch in ({"dpa": "no", "data_classes": []}, {"dpa": "unknown", "data_classes": []},
                  {"human_review": "no"}, {"human_review": "no", "criticality": "low"}):
        assert len(evaluate(Assessment(**{**GOOD, **patch}))["reasons"]) >= 8, patch
    assert evaluate(Assessment(**{**GOOD, "human_review": "no"}))["status"] == "APPROVE WITH CONDITIONS"


def test_unrecognised_data_class_flagged_unknown():
    r = evaluate(Assessment(**{**GOOD, "data_classes": ["secret-stuff"]}))
    assert r["status"] == "INSUFFICIENT EVIDENCE"
    assert any("Unrecognised data class" in x["text"] for x in r["reasons"])
    inv = {**GOOD, "training": "yes", "data_classes": ["public", "biometrics"]}
    assert evaluate(Assessment(**inv))["status"] != "APPROVE"


def test_signoff_snapshot_and_drift():
    signed = {**GOOD, "assessed_by": "Priya", "signoff_date": "2027-01-01",
              "signoff_verdict": "APPROVE"}
    r = evaluate(Assessment(**signed))
    assert r["sign_off"] == {"assessed_by": "Priya", "date": "2027-01-01", "verdict": "APPROVE"}
    assert r["drift"] is None
    r2 = evaluate(Assessment(**{**signed, "training": "yes"}))
    assert r2["status"] == "BLOCK" and "Verdict drift" in r2["drift"]
    # stored + listed with snapshot; re-post same id upserts, no duplicate
    assert c.post("/assessments", json={**signed, "id": "so1"}).status_code == 201
    assert c.post("/assessments", json={**signed, "id": "so1", "training": "yes"}).status_code == 201
    rows = [x for x in c.get("/assessments").json()["assessments"] if x["id"] == "so1"]
    assert len(rows) == 1 and rows[0]["assessed_by"] == "Priya"
    assert rows[0]["signoff_verdict"] == "APPROVE" and rows[0]["verdict"] == "BLOCK"
