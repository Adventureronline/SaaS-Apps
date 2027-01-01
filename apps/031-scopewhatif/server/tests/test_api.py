import os
os.environ["SQLITE_PATH"] = "/tmp/scopewhatif-test.db"
if os.path.exists("/tmp/scopewhatif-test.db"):
    os.remove("/tmp/scopewhatif-test.db")
from fastapi.testclient import TestClient
from app.main import app

c = TestClient(app)
PERM = {"id": "p1", "tool": "payments", "action": "pay", "resourcePattern": "invoices/*",
        "environment": "any", "maxAmount": 500, "maxRecords": None,
        "approvalRequired": False, "deny": False, "enabled": True}
STEP = {"id": "s1", "label": "pay", "tool": "payments", "action": "pay",
        "resource": "invoices/1", "amount": 500, "records": None, "environment": "staging"}

def sim(perms, steps):
    r = c.post("/simulate", json={"permissions": perms, "steps": steps})
    assert r.status_code == 200, r.text
    return r.json()

def test_health_zero_calls_never_executes():
    assert c.get("/health").json() == {"ok": True, "app": "ScopeWhatIf", "llm_calls": 0, "executes": False}

def test_at_cap_allowed_over_cap_approval():
    assert sim([PERM], [STEP])["results"][0]["decision"] == "ALLOW"          # exactly $500 cap
    assert sim([PERM], [{**STEP, "amount": 500.01}])["results"][0]["decision"] == "NEEDS APPROVAL"

def test_deny_overrides_allow_and_unknown_denied():
    deny = {**PERM, "id": "p2", "deny": True}
    assert sim([PERM, deny], [STEP])["results"][0]["decision"] == "DENY"
    assert sim([PERM], [{**STEP, "tool": "browser"}])["results"][0]["decision"] == "DENY"
    assert sim([PERM], [{**STEP, "action": "teleport"}])["results"][0]["decision"] == "DENY"

def test_prod_delete_never_plain_allow_and_env_mismatch():
    p = {**PERM, "tool": "db", "action": "delete", "resourcePattern": "tables/*",
         "environment": "prod", "maxAmount": None}
    s = {**STEP, "tool": "db", "action": "delete", "resource": "tables/users",
         "amount": None, "environment": "prod"}
    assert sim([p], [s])["results"][0]["decision"] == "NEEDS APPROVAL"
    staging_only = {**p, "action": "write", "environment": "staging"}
    assert sim([staging_only], [{**s, "action": "write"}])["results"][0]["decision"] == "DENY"

def test_counts_and_spend():
    out = sim([PERM], [STEP, {**STEP, "id": "s2", "amount": 2400, "environment": "prod"}])
    assert out["counts"] == {"ALLOW": 1, "NEEDS APPROVAL": 1, "DENY": 0}
    assert out["spendAllowed"] == 500 and out["spendPending"] == 2400
    assert out["executes"] is False and out["llm_calls"] == 0

def test_api_key_payload_rejected():
    r = c.post("/simulate", json={"permissions": [PERM], "steps": [STEP], "api_key": "sk-test"})
    assert r.status_code == 422
    r = c.post("/simulate", json={"permissions": [{**PERM, "apiKey": "sk-test"}], "steps": [STEP]})
    assert r.status_code == 422
