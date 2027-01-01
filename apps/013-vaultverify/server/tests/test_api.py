import os
from datetime import date, timedelta
os.environ["DATABASE_URL"] = "sqlite:///:memory:"
from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)
TODAY = date.today()


def make_job(**kw):
    body = {"name": "DB nightly", "source": "db1", "rto_target_min": 240,
            "rpo_target_min": 1440, "retention_days": 30, "immutable": True,
            "last_success": str(TODAY)}
    body.update(kw)
    r = c.post("/jobs", json=body)
    assert r.status_code in (200, 201), r.text
    return r.json()


def row_for(job_id):
    rows = c.get("/coverage").json()["rows"]
    return next(r for r in rows if r["job"]["id"] == job_id)


def test_empty_vault_is_unknown_not_zero_percent():
    cov = c.get("/coverage").json()
    assert cov["total"] == 0 and cov["pct"] is None and cov["assessed"] is False
    assert c.get("/health").json()["version"] == "0.3.0"


def test_flow_verified_only_with_checksum_proof():
    j = make_job()
    assert row_for(j["id"])["verified"] is False
    assert "never restore-tested" in row_for(j["id"])["gaps"]
    # Passing drill WITHOUT checksum proof must not verify.
    d = c.post("/drills", json={"job_id": j["id"], "result": "pass",
                                "rto_actual_min": 90, "rpo_actual_min": 600})
    assert d.status_code == 201
    r = row_for(j["id"])
    assert r["verified"] is False
    assert "checksum not verified in last drill" in r["gaps"]
    # With checksum proof it verifies.
    c.post("/drills", json={"job_id": j["id"], "result": "pass", "rto_actual_min": 90,
                            "rpo_actual_min": 600, "checksum_ok": True})
    assert row_for(j["id"])["verified"] is True


def test_unknowns_block_verified_and_never_read_as_zero():
    j = make_job(name="Imported unknown", retention_days=0, rto_target_min=0,
                 rpo_target_min=0, immutable=None, last_success="",
                 provenance="restic snapshots --json import",
                 imported_at="2026-12-26T10:00:00Z", external_key="restic|h|/db")
    c.post("/drills", json={"job_id": j["id"], "result": "pass", "rto_actual_min": 10,
                            "rpo_actual_min": 10, "checksum_ok": True})
    r = row_for(j["id"])
    assert r["verified"] is False
    for s in ("retention unknown", "RTO target unknown", "RPO target unknown",
              "immutability / air-gap unknown", "last backup success unknown"):
        assert any(s in g for g in r["gaps"]), (s, r["gaps"])
    assert r["job"]["provenance"].startswith("restic")
    # Known-mutable is a distinct, stronger finding.
    j2 = make_job(name="Mutable", immutable=False)
    assert any("ransomware" in g for g in row_for(j2["id"])["gaps"])


def test_partial_and_stale_and_over_target_gaps():
    j = make_job(name="File server", schedule="daily 01:00",
                 last_success=str(TODAY - timedelta(days=6)))
    c.post("/drills", json={"job_id": j["id"], "result": "partial",
                            "date": str(TODAY - timedelta(days=47)),
                            "rto_actual_min": 9999, "rpo_actual_min": 9999,
                            "checksum_ok": False})
    gaps = row_for(j["id"])["gaps"]
    assert any("untested 47d" in g for g in gaps)
    assert any("partial" in g for g in gaps)
    assert any("checksum mismatch" in g for g in gaps)
    assert any("RTO over target" in g for g in gaps)
    assert any("last backup success 6d ago" in g for g in gaps)
    due = c.get("/drill-due").json()
    assert any(d["job_id"] == j["id"] and d["untested_days"] == 47 for d in due)


def test_weekly_job_not_stale_at_6_days():
    j = make_job(name="CRM export", schedule="weekly",
                 last_success=str(TODAY - timedelta(days=6)))
    assert not any("last backup" in g for g in row_for(j["id"])["gaps"])


def test_derived_rpo_interval_and_reimport_dedupe():
    ts = [f"{TODAY}T02:00:00Z", f"{TODAY - timedelta(days=1)}T02:00:00Z",
          f"{TODAY - timedelta(days=4)}T02:00:00Z"]
    j = make_job(name="restic db", external_key="restic|db|/srv",
                 backup_timestamps=ts, provenance="restic snapshots --json import")
    c.post("/drills", json={"job_id": j["id"], "result": "pass", "rto_actual_min": 10,
                            "rpo_actual_min": 10, "checksum_ok": True,
                            "rpo_source": "derived",
                            "backup_point_at": f"{TODAY - timedelta(days=1)}T02:00:00Z"})
    r = row_for(j["id"])
    assert r["derived_worst_interval_min"] == 3 * 1440
    assert any("derived from 3" in g for g in r["gaps"]) and r["verified"] is False
    # Re-import same external_key: updates in place, timestamps union, no duplicate.
    again = c.post("/jobs", json={"name": "restic db", "external_key": "restic|db|/srv",
                                  "backup_timestamps": ts,
                                  "provenance": "restic snapshots --json import"})
    assert again.status_code == 200 and again.json()["id"] == j["id"]
    assert len(again.json()["backup_timestamps"]) == 3
    assert sum(1 for x in c.get("/jobs").json() if x["name"] == "restic db") == 1
    # Hand-set fields survived the re-import.
    assert again.json()["rto_target_min"] == 240 and again.json()["immutable"] is True


def test_edit_in_place_job_and_drill():
    j = make_job(name="Edit me", immutable=None)
    r = c.put(f"/jobs/{j['id']}", json={"name": "Edited", "source": "db1",
                                        "retention_days": 30, "rto_target_min": 240,
                                        "rpo_target_min": 1440, "immutable": True,
                                        "last_success": str(TODAY)})
    assert r.status_code == 200 and r.json()["name"] == "Edited"
    d = c.post("/drills", json={"job_id": j["id"], "result": "fail",
                                "rto_actual_min": 10, "rpo_actual_min": 10}).json()
    r = c.put(f"/drills/{d['id']}", json={"job_id": j["id"], "result": "pass",
                                          "rto_actual_min": 10, "rpo_actual_min": 10,
                                          "checksum_ok": True})
    assert r.status_code == 200
    assert row_for(j["id"])["verified"] is True  # history kept, record corrected
    assert c.put("/jobs/nope", json={"name": "X"}).status_code == 404
    assert c.put("/drills/nope", json={"job_id": j["id"], "result": "pass",
                                       "rto_actual_min": 1, "rpo_actual_min": 1}).status_code == 404


def test_validation_rejects_bad_input():
    assert c.post("/jobs", json={"name": "  "}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "rto_target_min": -1}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "rpo_target_min": -5}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "retention_days": -1}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "last_success": "2026-02-31"}).status_code == 422
    future = str(TODAY + timedelta(days=3))
    assert c.post("/jobs", json={"name": "X", "last_success": future}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "backup_timestamps": ["garbage"]}).status_code == 422
    assert c.post("/jobs", json={"name": "X",
                                 "backup_timestamps": [f"{future}T02:00:00Z"]}).status_code == 422
    j = make_job(name="Valid")
    assert c.post("/drills", json={"job_id": j["id"], "result": "pass",
                                   "rto_actual_min": -1, "rpo_actual_min": 1}).status_code == 422
    assert c.post("/drills", json={"job_id": j["id"], "result": "great",
                                   "rto_actual_min": 1, "rpo_actual_min": 1}).status_code == 422
    assert c.post("/drills", json={"job_id": j["id"], "result": "pass", "date": future,
                                   "rto_actual_min": 1, "rpo_actual_min": 1}).status_code == 422
    assert c.post("/drills", json={"job_id": j["id"], "result": "pass", "rto_actual_min": 1,
                                   "rpo_actual_min": 1, "rpo_source": "guessed"}).status_code == 422


def test_secrets_redacted_from_stored_source_and_key():
    j = make_job(name="Secretive", source="ssh://backup:hunter2@vault/repo",
                 external_key="borg|ssh://backup:hunter2@vault/repo|db")
    assert "hunter2" not in str(j)
    assert "hunter2" not in str(c.get("/jobs").json())


def test_bad_drill_unknown_job():
    assert c.post("/drills", json={"job_id": "nope", "result": "pass",
                                   "rto_actual_min": 1, "rpo_actual_min": 1}).status_code == 404


def test_hash():
    r = c.post("/hash?expected=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
               files={"file": ("b.bin", b"abc")}).json()
    assert r["sha256"].startswith("ba7816") and r["match"] is True and r["size"] == 3
    r = c.post("/hash", files={"file": ("b.bin", b"abc")}).json()
    assert r["match"] is None
    # A truncated expected hash is a client error, not a scary "mismatch".
    assert c.post("/hash?expected=ba7816", files={"file": ("b.bin", b"abc")}).status_code == 422
