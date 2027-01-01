import os
os.environ["SQLITE_PATH"] = "/tmp/credcensus-test.db"
if os.path.exists("/tmp/credcensus-test.db"): os.remove("/tmp/credcensus-test.db")
from fastapi.testclient import TestClient
from app.main import app, findings

c = TestClient(app)
BASE = {"name": "payments-key", "type": "api-key", "owner": "priya", "system": "Stripe",
        "environment": "prod", "scope": "charges:write", "created": "2026-01-01",
        "expiry": "2027-06-01", "last_used": "2026-12-30"}

def test_health_zero_llm():
    r = c.get("/health"); assert r.status_code == 200 and r.json()["llm_calls"] == 0

def test_secret_value_refused_and_not_stored():
    r = c.post("/credentials", json={**BASE, "name": "leaked", "scope": "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789"})
    assert r.status_code == 422 and "refused" in r.json()["detail"]
    r = c.post("/credentials", json={**BASE, "name": "leaked2", "value": "hunter2"})
    assert r.status_code == 422
    names = [x["name"] for x in c.get("/credentials").json()["credentials"]]
    assert "leaked" not in names and "leaked2" not in names

def test_census_counts_and_coverage():
    assert c.post("/credentials", json=BASE).status_code == 200
    assert c.post("/credentials", json={**BASE, "name": "orphan", "owner": "", "scope": "admin", "expiry": ""}).status_code == 200
    s = c.get("/summary", params={"today": "2027-01-01"}).json()
    assert s["active"] == 2 and s["by_owner"]["priya"] == 1 and s["by_owner"]["(ownerless)"] == 1
    rules = {f["rule"] for f in s["findings"]}
    assert {"ownerless", "admin-scope", "prod-no-expiry"} <= rules
    # ownerless 6 + admin 6 + prod-no-expiry 4 = 16
    assert s["coverage_score"] == 84 and sum(d["points"] for d in s["deductions"]) == 16

def test_unknown_last_used_never_unused_and_revoked_excluded():
    cred = {"id": "x", "name": "k", "type": "token", "owner": "a", "system": "AWS", "env": "prod",
            "scope": "read", "created": "2026-01-01", "expiry": "2027-06-01", "last_used": "",
            "shared": 0, "status": "active"}
    assert not any(f["rule"] == "unused" for f in findings([cred], "2027-01-01"))
    revoked_admin = {**cred, "scope": "AdministratorAccess", "owner": "", "expiry": "2020-01-01", "status": "revoked"}
    assert findings([revoked_admin], "2027-01-01") == []

def test_expired_yesterday_vs_expires_tomorrow():
    cred = {"id": "x", "name": "k", "type": "token", "owner": "a", "system": "AWS", "env": "dev",
            "scope": "read", "created": "2026-01-01", "expiry": "2026-12-31", "last_used": "2026-12-30",
            "shared": 0, "status": "active"}
    assert "expired" in {f["rule"] for f in findings([cred], "2027-01-01")}
    rules = {f["rule"] for f in findings([{**cred, "expiry": "2027-01-02"}], "2027-01-01")}
    assert "expiring-soon" in rules and "expired" not in rules
