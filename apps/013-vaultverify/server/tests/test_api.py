import os
from datetime import date, timedelta
os.environ["DATABASE_URL"] = "sqlite:///:memory:"
from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)
TODAY = date.today()


def make_job(**kw):
    body = {"name": "DB nightly", "source": "db1", "rto_target_min": 240, "rpo_target_min": 1440}
    body.update(kw)
    r = c.post("/jobs", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def row_for(job_id):
    rows = c.get("/coverage").json()["rows"]
    return next(r for r in rows if r["job"]["id"] == job_id)


def test_flow_verified_only_with_checksum_proof():
    assert c.get("/health").json()["status"] == "ok"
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


def test_weekly_job_not_stale_at_6_days():
    j = make_job(name="CRM export", schedule="weekly",
                 last_success=str(TODAY - timedelta(days=6)))
    assert not any("last backup" in g for g in row_for(j["id"])["gaps"])


def test_validation_rejects_bad_input():
    assert c.post("/jobs", json={"name": "  "}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "rto_target_min": 0}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "rpo_target_min": -5}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "retention_days": 0}).status_code == 422
    assert c.post("/jobs", json={"name": "X", "last_success": "2026-02-31"}).status_code == 422
    future = str(TODAY + timedelta(days=3))
    assert c.post("/jobs", json={"name": "X", "last_success": future}).status_code == 422
    j = make_job(name="Valid")
    assert c.post("/drills", json={"job_id": j["id"], "result": "pass",
                                   "rto_actual_min": -1, "rpo_actual_min": 1}).status_code == 422
    assert c.post("/drills", json={"job_id": j["id"], "result": "great",
                                   "rto_actual_min": 1, "rpo_actual_min": 1}).status_code == 422
    assert c.post("/drills", json={"job_id": j["id"], "result": "pass", "date": future,
                                   "rto_actual_min": 1, "rpo_actual_min": 1}).status_code == 422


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
