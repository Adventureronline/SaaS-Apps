import os, tempfile
from datetime import date, timedelta
os.environ["RETENTIONRADAR_DB"] = tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)
old = (date.today() - timedelta(days=900)).isoformat()

def rec(rid, **kw):
    body = {"id": rid, "system": "CRM", "category": "Leads", "owner": "Growth",
            "legalBasis": "Consent", "collectedDate": old, "retentionDays": 365, "records": 100}
    body.update(kw); return body

def test_hold_conflict_and_disposal_blocked():
    assert c.post("/records", json=rec("held", legalHold=True, holdReason="Matter ET-1")).status_code == 200
    rows = {r["id"]: r for r in c.get("/records").json()}
    assert rows["held"]["status"] == "hold-protected"  # overdue but never delete-now
    d = {"id": "d1", "recordId": "held", "date": date.today().isoformat(),
         "method": "Shred", "actor": "IT", "recordsDestroyed": 100}
    assert c.post("/disposals", json=d).status_code == 409
    codes = [f["code"] for f in c.get("/findings").json()]
    assert "HOLD_CONFLICT" in codes

def test_delete_now_and_disposal_flow():
    assert c.post("/records", json=rec("free")).json()["status"] == "delete-now"
    d = {"id": "d2", "recordId": "free", "date": date.today().isoformat(),
         "method": "Crypto-shredding", "actor": "IT Ops", "recordsDestroyed": 100, "certificate": "CERT-1"}
    assert c.post("/disposals", json=d).status_code == 200
    rows = {r["id"]: r for r in c.get("/records").json()}
    assert rows["free"]["status"] == "disposed"

def test_hold_requires_reason_and_invalid_dates():
    assert c.post("/records", json=rec("noreason", legalHold=True)).status_code == 422
    assert c.post("/records", json=rec("bad", collectedDate="2026-02-31")).json()["status"] == "invalid"
    assert c.get("/health").json()["ok"] is True
