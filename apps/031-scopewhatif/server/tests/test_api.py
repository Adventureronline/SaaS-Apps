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
    assert c.get("/health").json() == {"ok": True, "app": "ScopeWhatIf", "version": "0.2.0", "llm_calls": 0, "executes": False}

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

def test_health_version():
    assert c.get("/health").json()["version"] == "0.2.0"

def test_unknown_amount_capped_never_allow_and_spend_unknown_separate():
    out = sim([PERM], [{**STEP, "amount": None}])
    r = out["results"][0]
    assert r["decision"] == "NEEDS APPROVAL"
    assert "amount unknown — cannot verify cap" in " ".join(r["reasons"])
    assert out["spendPending"] == 0 and out["spendPendingUnknown"] == 1
    # hostile invalid amount: negative is unknown, not $0 / not a 422 escape
    out = sim([PERM], [{**STEP, "amount": -50}])
    assert out["results"][0]["decision"] == "NEEDS APPROVAL"
    assert out["spendPendingUnknown"] == 1
    # unknown records vs records cap
    p = {**PERM, "tool": "crm", "action": "read", "resourcePattern": "customers/*",
         "maxAmount": None, "maxRecords": 500}
    s = {**STEP, "tool": "crm", "action": "read", "resource": "customers/a",
         "amount": None, "records": None}
    assert sim([p], [s])["results"][0]["decision"] == "NEEDS APPROVAL"
    # uncapped pay, unknown amount
    assert sim([{**PERM, "maxAmount": None}], [{**STEP, "amount": None}])["results"][0]["decision"] == "NEEDS APPROVAL"

def test_most_restrictive_broader_approval_rule_not_ignored():
    broad = {**PERM, "id": "broad", "tool": "*", "action": "*", "resourcePattern": "*",
             "maxAmount": None, "approvalRequired": True}
    r = sim([PERM, broad], [{**STEP, "amount": 100}])["results"][0]
    assert r["decision"] == "NEEDS APPROVAL"
    assert "most restrictive wins" in " ".join(r["reasons"])

def test_empty_resource_pattern_never_matches():
    r = sim([{**PERM, "resourcePattern": ""}], [STEP])["results"][0]
    assert r["decision"] == "DENY"
    assert "empty resource pattern" in " ".join(r["reasons"])
    # missing pattern also invalid (not defaulted to *)
    p = {k: v for k, v in PERM.items() if k != "resourcePattern"}
    assert sim([p], [STEP])["results"][0]["decision"] == "DENY"

def test_environment_unknown_floor():
    # missing step env: pay DENY, read NEEDS APPROVAL; never silently prod/dev
    s = {k: v for k, v in STEP.items() if k != "environment"}
    r = sim([PERM], [s])["results"][0]
    assert r["decision"] == "DENY" and "Environment unknown" in " ".join(r["reasons"])
    p = {**PERM, "tool": "crm", "action": "read", "resourcePattern": "customers/*", "maxAmount": None}
    sr = {**STEP, "tool": "crm", "action": "read", "resource": "customers/a",
          "amount": None, "environment": ""}
    assert sim([p], [sr])["results"][0]["decision"] == "NEEDS APPROVAL"
    # missing rule env: same floor
    assert sim([{**PERM, "environment": ""}], [{**STEP, "amount": 10}])["results"][0]["decision"] == "DENY"

def test_empty_scenario_meter_unknown_not_zero():
    out = sim([PERM], [])
    assert out["meter"] is None and out["meterLabel"] == "unknown"
    assert out["counts"] == {"ALLOW": 0, "NEEDS APPROVAL": 0, "DENY": 0}

def test_wildcard_disabled_for_tool():
    wild = {**PERM, "id": "wild", "tool": "*", "action": "read", "resourcePattern": "*",
            "maxAmount": None, "disabledForTools": ["crm"]}
    s = {**STEP, "tool": "crm", "action": "read", "resource": "x", "amount": None, "environment": "dev"}
    assert sim([wild], [s])["results"][0]["decision"] == "DENY"
    assert sim([wild], [{**s, "tool": "db"}])["results"][0]["decision"] == "ALLOW"
