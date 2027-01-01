import json, os, tempfile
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

def rows():
    return {r["id"]: r for r in c.get("/records").json()}

def test_hold_conflict_and_disposal_blocked():
    assert c.post("/records", json=rec("held", legalHold=True, holdReason="Matter ET-1",
                                       holdSince=date.today().isoformat())).status_code == 200
    assert rows()["held"]["status"] == "hold-protected"  # overdue but never delete-now
    d = {"id": "d1", "recordId": "held", "date": date.today().isoformat(),
         "method": "Shred", "actor": "IT", "recordsDestroyed": 100}
    assert c.post("/disposals", json=d).status_code == 409
    codes = [f["code"] for f in c.get("/findings").json()]
    assert "HOLD_CONFLICT" in codes

def test_delete_now_and_disposal_flow():
    assert c.post("/records", json=rec("free")).json()["status"] == "delete-now"
    d = {"id": "d2", "recordId": "free", "date": date.today().isoformat(),
         "method": "Crypto-shredding", "actor": "IT Ops", "recordsDestroyed": 100, "certificate": "CERT-1"}
    res = c.post("/disposals", json=d)
    assert res.status_code == 200 and res.json()["remainingRecords"] == 0 and res.json()["disposed"] is True
    assert rows()["free"]["status"] == "disposed"

def test_hold_requires_reason_and_invalid_dates():
    assert c.post("/records", json=rec("noreason", legalHold=True)).status_code == 422
    assert c.post("/records", json=rec("bad", collectedDate="2026-02-31")).json()["status"] == "invalid"
    health = c.get("/health").json()
    assert health["ok"] is True and health["version"] == "0.2.0"

def test_held_due_soon_wording_never_schedule_disposal():
    soon = (date.today() - timedelta(days=350)).isoformat()  # delete-by in 15d
    c.post("/records", json=rec("held-soon", collectedDate=soon, legalHold=True,
                                holdReason="Matter X", holdSince=date.today().isoformat()))
    assert rows()["held-soon"]["status"] == "due-soon"
    msgs = [f["message"] for f in c.get("/findings").json() if f["recordId"] == "held-soon"]
    assert any("do NOT schedule disposal" in m for m in msgs)
    assert not any("— schedule disposal" in m for m in msgs)
    d = {"id": "d-held-soon", "recordId": "held-soon", "date": date.today().isoformat(),
         "method": "Shred", "actor": "IT", "recordsDestroyed": 1}
    assert c.post("/disposals", json=d).status_code == 409
    # inverse: releasing the hold (edit-in-place upsert) makes it schedulable
    c.post("/records", json=rec("held-soon", collectedDate=soon))
    msgs = [f["message"] for f in c.get("/findings").json() if f["recordId"] == "held-soon"]
    assert any("— schedule disposal" in m for m in msgs)

def test_blank_retention_is_unknown_never_zero():
    body = rec("blank-ret"); del body["retentionDays"]; del body["records"]
    r = c.post("/records", json=body).json()
    assert r["retentionDays"] is None and r["records"] is None
    assert r["status"] == "invalid" and r["deleteBy"] is None and r["daysOverdue"] is None
    d = {"id": "d-blank", "recordId": "blank-ret", "date": date.today().isoformat(),
         "method": "Shred", "actor": "IT", "recordsDestroyed": 1}
    assert c.post("/disposals", json=d).status_code == 422
    # negative retention is unknown too, not clamped
    assert c.post("/records", json=rec("neg-ret", retentionDays=-5)).json()["retentionDays"] is None

def test_partial_disposals_accumulate_and_inverse_restores():
    c.post("/records", json=rec("partial", records=100))
    def disp(did, n):
        return {"id": did, "recordId": "partial", "date": date.today().isoformat(),
                "method": "Shred", "actor": "IT", "recordsDestroyed": n}
    r = c.post("/disposals", json=disp("p1", 40)).json()
    assert r["remainingRecords"] == 60 and r["disposed"] is False
    assert rows()["partial"]["status"] == "delete-now"
    assert c.post("/disposals", json=disp("p2", 70)).status_code == 422  # over remaining
    assert c.post("/disposals", json=disp("p2", 0)).status_code == 422
    r = c.post("/disposals", json=disp("p2", 60)).json()
    assert r["remainingRecords"] == 0 and r["disposed"] is True
    # inverse: deleting a disposal restores remaining and un-disposes
    r = c.delete("/disposals/p2").json()
    assert r["remainingRecords"] == 60
    assert rows()["partial"]["status"] == "delete-now"
    assert any(f["code"] == "PARTIAL_DISPOSAL" for f in c.get("/findings").json()
               if f["recordId"] == "partial")

def test_sample_purged_on_first_real_and_excluded_from_findings():
    c.post("/records", json=rec("sample-1", system="CRM (SAMPLE)", sample=True))
    assert "sample-1" in rows()
    # real rows already exist, so sample never appears in findings
    assert all(f["recordId"] != "sample-1" for f in c.get("/findings").json())
    c.post("/records", json=rec("real-after-sample"))
    assert "sample-1" not in rows()  # purged

def test_import_s3_azure_ropa_and_dedupe():
    s3 = json.dumps({"Bucket": "acme-logs", "Rules": [
        {"ID": "expire-logs", "Status": "Enabled", "Filter": {"Prefix": "logs/"}, "Expiration": {"Days": 365}},
        {"ID": "off", "Status": "Disabled", "Filter": {"Prefix": "old/"}, "Expiration": {"Days": 30}},
        {"ID": "arch", "Status": "Enabled", "Filter": {"Prefix": "a/"}, "Transitions": [{"Days": 90, "StorageClass": "GLACIER"}]},
    ]})
    res = c.post("/import", json={"text": s3}).json()
    assert res["format"] == "s3-lifecycle" and res["imported"] == 3
    got = rows()
    assert got["s3-acme-logs-expire-logs"]["retentionDays"] == 365
    assert got["s3-acme-logs-expire-logs"]["status"] == "invalid"  # collected unknown
    assert got["s3-acme-logs-expire-logs"]["source"].startswith("AWS S3")
    assert got["s3-acme-logs-expire-logs"]["checkedAt"] == date.today().isoformat()
    assert got["s3-acme-logs-off"]["retentionDays"] is None
    assert got["s3-acme-logs-arch"]["retentionDays"] is None
    # re-import dedupes/upserts
    res2 = c.post("/import", json={"text": s3}).json()
    assert res2["added"] == 0 and res2["updated"] == 3

    azure = json.dumps({"rules": [
        {"name": "delete-old", "enabled": True, "type": "Lifecycle",
         "definition": {"filters": {"blobTypes": ["blockBlob"], "prefixMatch": ["logs/"]},
                        "actions": {"baseBlob": {"delete": {"daysAfterModificationGreaterThan": 730}}}}},
        {"name": "off", "enabled": False, "type": "Lifecycle",
         "definition": {"filters": {"prefixMatch": ["x/"]},
                        "actions": {"baseBlob": {"delete": {"daysAfterModificationGreaterThan": 10}}}}},
    ]})
    res = c.post("/import", json={"text": azure}).json()
    assert res["format"] == "azure-lifecycle" and res["imported"] == 2
    assert rows()["azure-delete-old"]["retentionDays"] == 730
    assert rows()["azure-off"]["retentionDays"] is None

    ropa = ("Processing activity,System,Owner,Lawful basis,Start date,Retention period,Number of records,Special category data\n"
            "Recruitment,HR ATS,People,Legitimate interest,2024-06-01,1 year,\"3,200\",yes\n"
            "Marketing,CRM,Growth,Consent,2023-01-01,Indefinite,18400,no\n")
    res = c.post("/import", json={"text": ropa}).json()
    assert res["format"] == "ropa-csv" and res["imported"] == 2
    ropa_rows = [r for r in rows().values() if (r["source"] or "").startswith("RoPA")]
    assert len(ropa_rows) == 2
    rec_row = next(r for r in ropa_rows if r["category"] == "Recruitment")
    assert rec_row["retentionDays"] == 365 and rec_row["records"] == 3200
    assert rec_row["sensitivity"] == "special"
    mkt = next(r for r in ropa_rows if r["category"] == "Marketing")
    assert mkt["retentionDays"] is None and mkt["status"] == "invalid"

def test_backup_round_trip_incl_disposals_and_secret_redaction():
    c.post("/records", json=rec("secret-row", holdReason="token=supersecretvalue123",
                                source="https://user:pass@host.example/x?api_key=abc123"))
    backup = c.get("/backup").json()
    blob = json.dumps(backup)
    assert "supersecretvalue123" not in blob and "user:pass" not in blob and "abc123" not in blob
    assert backup["version"] == "0.2.0" and len(backup["disposals"]) >= 1
    before_records = len(backup["records"]); before_disps = len(backup["disposals"])
    # wipe via a one-record backup, then restore the real one
    c.post("/import", json={"text": json.dumps(
        {"app": "retentionradar", "version": "0.2.0", "records": [rec("only")], "disposals": []})})
    assert list(rows()) == ["only"]
    res = c.post("/import", json={"text": blob}).json()
    assert res["isBackup"] is True and res["imported"] == before_records
    assert res["disposals"] == before_disps
    assert len(rows()) == before_records
    assert len(c.get("/disposals").json()) == before_disps
    assert rows()["partial"]["remainingRecords"] == 60  # partial disposal survived round-trip

def test_dpdp_readiness():
    r = c.get("/dpdp").json()
    assert r["date"] == "2027-05-13"
    assert r["daysUntil"] == (date(2027, 5, 13) - date.today()).days
    assert "G.S.R. 846(E)" in r["source"]
    assert r["unknownDeleteBy"] >= 1  # lifecycle/blank rows counted as unknown, not safe

def test_unsafe_source_scheme_dropped():
    r = c.post("/records", json=rec("evil-src", source="javascript:alert(1)")).json()
    assert not (r["source"] or "").startswith("javascript:")
