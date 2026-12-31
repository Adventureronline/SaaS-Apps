import os, tempfile
os.environ["ROTATEWISE_DB"] = tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)

def test_health_metadata_only():
    r = c.get("/health"); assert r.status_code == 200 and r.json()["metadata_only"] is True

def test_overdue_and_expired_exception():
    r = c.post("/secrets", json={"name": "Payments key", "system": "Stripe", "owner": "platform",
        "environment": "prod", "kind": "api-key", "created_at": "2025-01-01",
        "last_rotated_at": "2026-08-01", "criticality": "critical", "dependents": ["checkout"]})
    assert r.status_code == 200 and r.json()["assessment"]["status"] == "overdue"
    r = c.post("/secrets", json={"name": "Legacy DB", "owner": "data", "environment": "prod",
        "kind": "database", "created_at": "2025-01-01", "last_rotated_at": "2026-06-01",
        "exception": {"reason": "freeze", "approved_by": "ciso", "expires_at": "2026-12-01"}})
    assert r.status_code == 200
    titles = [f["title"] for f in c.get("/findings", params={"today": "2026-12-31"}).json()]
    assert any("Overdue rotation: Payments key" in t for t in titles)
    assert any("Exception expired: Legacy DB" in t for t in titles)

def test_secret_values_refused():
    r = c.post("/secrets", json={"name": "AKIAIOSFODNN7EXAMPLE"})
    assert r.status_code == 422
    r = c.post("/secrets", json={"name": "Key", "notes": "password=hunter2"})
    assert r.status_code == 422
    r = c.post("/secrets", json={"name": "Key", "evidence_url": "javascript:alert(1)"})
    assert r.status_code == 422

def test_unknown_age_and_rotate():
    r = c.post("/secrets", json={"name": "Mystery key", "owner": "team"})
    assert r.json()["assessment"]["status"] == "unknown"
    sid = r.json()["id"]
    assert c.post(f"/secrets/{sid}/rotate").status_code == 200
    assert c.post("/secrets/99999/rotate").status_code == 404
    assert any(e["action"] == "rotated" for e in c.get("/audit").json())
