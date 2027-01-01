import json, os, tempfile
os.environ["ROTATEWISE_DB"] = tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app, assess, strip_secret_fields, POLICIES
from datetime import date
c = TestClient(app)
TODAY = date(2026, 12, 31)

def test_health_metadata_only():
    r = c.get("/health")
    assert r.status_code == 200 and r.json()["metadata_only"] is True
    assert r.json()["version"] == "0.2.0"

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
    assert c.post("/secrets", json={"name": "AKIAIOSFODNN7EXAMPLE"}).status_code == 422
    assert c.post("/secrets", json={"name": "Key", "notes": "password=hunter2"}).status_code == 422
    assert c.post("/secrets", json={"name": "Key", "evidence_url": "javascript:alert(1)"}).status_code == 422
    assert c.post("/secrets", json={"name": "Key", "environment": "production-ish"}).status_code == 422

def test_unknown_age_and_rotate():
    r = c.post("/secrets", json={"name": "Mystery key", "owner": "team", "environment": "prod"})
    assert r.json()["assessment"]["status"] == "unknown"
    sid = r.json()["id"]
    assert c.post(f"/secrets/{sid}/rotate").status_code == 200
    assert c.post("/secrets/99999/rotate").status_code == 404
    assert any(e["action"] == "rotated" for e in c.get("/audit").json())

def test_unknown_env_needs_classification_never_ok():
    # 200 days old: ok under lax dev 365d, must NOT read ok.
    s = {"name": "Unclassified", "environment": "unknown", "kind": "api-key",
         "created_at": "2026-06-14", "last_rotated_at": "2026-06-14"}
    a = assess(s, TODAY)
    assert a["status"] == "needs-classification" and a["policy_days"] is None
    # Even with a generous override it is never ok until classified.
    a2 = assess({**s, "policy_days_override": 3650, "last_rotated_at": "2026-12-30"}, TODAY)
    assert a2["status"] == "needs-classification"
    r = c.post("/secrets", json={**s, "name": "Unclassified API", "owner": "team"})
    assert r.json()["assessment"]["status"] == "needs-classification"
    titles = [f["title"] for f in c.get("/findings", params={"today": "2026-12-31"}).json()]
    assert any("Needs classification: Unclassified API" in t for t in titles)

def test_future_date_invalid_never_ok():
    s = {"name": "Future", "environment": "prod", "kind": "api-key",
         "created_at": "2026-01-01", "last_rotated_at": "2027-06-01"}
    a = assess(s, TODAY)
    assert a["status"] == "unknown" and "future" in a["invalid_date"] and a["days_left"] is None

def test_exception_boundary_local_date():
    s = {"name": "Boundary", "environment": "prod", "kind": "api-key",
         "created_at": "2025-01-01", "last_rotated_at": "2026-08-01",
         "exception": {"reason": "freeze", "approved_by": "ciso", "expires_at": "2026-12-31"}}
    # Honored through the expiry day itself (local date), expired the next day.
    assert assess(s, date(2026, 12, 31))["status"] == "exception"
    after = assess(s, date(2027, 1, 1))
    assert after["status"] == "overdue" and after["exception_expired"] is True

def test_strip_secret_fields_counted():
    clean, n = strip_secret_fields({"name": "K", "SecretString": "abc",
        "nested": {"api_key": "xyz", "password_last_changed": "2026-01-01"},
        "Tags": [{"Key": "env", "Value": "prod"}]})
    assert n == 2 and "abc" not in json.dumps(clean) and "xyz" not in json.dumps(clean)
    assert clean["nested"]["password_last_changed"] == "2026-01-01"
    assert clean["Tags"][0]["Value"] == "prod"

def test_import_aws_sm_strips_value_and_dedupes():
    payload = {"SecretList": [{
        "Name": "prod/payments", "ARN": "arn:aws:secretsmanager:us-east-1:123456789012:secret:prod/payments",
        "CreatedDate": "2025-01-01T00:00:00Z", "LastRotatedDate": "2026-11-01T00:00:00Z",
        "RotationEnabled": False, "RotationRules": {"AutomaticallyAfterDays": 30},
        "SecretString": '{"password":"planted-aws-value"}',
        "Tags": [{"Key": "environment", "Value": "prod"}, {"Key": "owner", "Value": "platform"}]}]}
    r = c.post("/import", json={"text": json.dumps(payload)}).json()
    assert r["format"] == "aws-secrets-manager" and r["added"] == 1
    assert r["stripped_secret_fields"] == 1
    secrets = c.get("/secrets").json()
    assert "planted-aws-value" not in json.dumps(secrets)
    rec = [s for s in secrets if s["name"] == "prod/payments"][0]
    assert rec["environment"] == "prod" and rec["rotation_enabled"] is False
    assert rec["source"] == "import:aws-secrets-manager" and rec["imported_at"]
    # Re-import updates in place, no duplicate.
    r2 = c.post("/import", json={"text": json.dumps(payload)}).json()
    assert r2["added"] == 0 and r2["updated"] == 1
    assert len([s for s in c.get("/secrets").json() if s["name"] == "prod/payments"]) == 1
    titles = [f["title"] for f in c.get("/findings", params={"today": "2026-12-31"}).json()]
    assert any("Auto-rotation off: prod/payments" in t for t in titles)

def test_import_iam_and_azure():
    iam = ("user,arn,user_creation_time,password_enabled,password_last_changed,password_next_rotation,mfa_active,"
           "access_key_1_active,access_key_1_last_rotated,access_key_2_active\n"
           "alice,arn:aws:iam::123456789012:user/alice,2025-01-01T00:00:00+00:00,true,2026-06-01T00:00:00+00:00,"
           "2026-08-30T00:00:00+00:00,false,true,2026-03-01T00:00:00+00:00,false")
    r = c.post("/import", json={"text": iam}).json()
    assert r["format"] == "iam-credential-report" and r["added"] == 2
    rec = [s for s in c.get("/secrets").json() if s["name"] == "IAM user alice — console password"][0]
    assert rec["environment"] == "unknown" and rec["policy_days_override"] == 90
    azure = json.dumps([{"name": "db-conn", "id": "https://myvault.vault.azure.net/secrets/db-conn/abc",
        "attributes": {"enabled": True, "created": "2025-01-01T00:00:00Z", "updated": "2026-10-01T00:00:00Z"},
        "tags": {"environment": "staging", "owner": "data"}, "value": "planted-azure-value"}])
    r = c.post("/import", json={"text": azure}).json()
    assert r["format"] == "azure-key-vault" and r["stripped_secret_fields"] == 1
    assert "planted-azure-value" not in json.dumps(c.get("/secrets").json())

def test_edit_in_place_and_backup_round_trip():
    r = c.post("/secrets", json={"name": "Editable", "system": "sys", "owner": "team",
        "environment": "prod", "created_at": "2025-01-01", "last_rotated_at": "2026-08-01",
        "dependents": ["api"], "policy_days_override": 45,
        "exception": {"reason": "freeze", "approved_by": "ciso", "expires_at": "2027-03-01"}})
    sid = r.json()["id"]
    r = c.put(f"/secrets/{sid}", json={"name": "Editable", "system": "sys", "owner": "new-team",
        "environment": "staging", "created_at": "2025-01-01", "last_rotated_at": "2026-12-01",
        "dependents": ["api", "worker"], "policy_days_override": 45,
        "exception": {"reason": "freeze", "approved_by": "ciso", "expires_at": "2027-03-01"}})
    assert r.status_code == 200 and r.json()["id"] == sid
    assert c.put("/secrets/99999", json={"name": "Nope"}).status_code == 404
    backup = c.get("/backup").json()
    assert backup["version"] == "0.2.0"
    rec = [s for s in backup["items"] if s["name"] == "Editable"][0]
    assert rec["dependents"] == ["api", "worker"] and rec["policy_days_override"] == 45
    assert rec["exception"]["expires_at"] == "2027-03-01" and rec["owner"] == "new-team"
    # Restoring the backup dedupes instead of duplicating.
    before = len(c.get("/secrets").json())
    r = c.post("/import", json={"text": json.dumps(backup)}).json()
    assert r["added"] == 0 and len(c.get("/secrets").json()) == before
