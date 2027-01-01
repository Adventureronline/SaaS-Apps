import os
os.environ["SQLITE_PATH"] = "/tmp/credcensus-test.db"
if os.path.exists("/tmp/credcensus-test.db"): os.remove("/tmp/credcensus-test.db")
from fastapi.testclient import TestClient
from app.main import app, findings, coverage, is_admin_scope, looks_like_secret

c = TestClient(app)
BASE = {"name": "payments-key", "type": "api-key", "owner": "priya", "system": "Stripe",
        "environment": "prod", "scope": "charges:write", "created": "2026-01-01",
        "expiry": "2027-06-01", "last_used": "2026-12-30"}
# FAKE secret-shaped strings only — never real credentials.
FAKE = {"stripe": "sk_live_FAKEFAKE1234", "hex": "0123456789abcdef0123456789abcdef",
        "segmented": "FAKEsegment12345678-FAKEsegment87654321", "aws": "AKIAFAKEFAKEFAKEFAKE"}

def clear():
    assert c.delete("/credentials").status_code == 200

def names():
    return [x["name"] for x in c.get("/credentials").json()["credentials"]]

def test_health_zero_llm_and_version():
    r = c.get("/health"); assert r.status_code == 200
    assert r.json()["llm_calls"] == 0 and r.json()["version"] == "0.2.0"

def test_secret_refusal_everywhere_and_not_stored_or_exported():
    clear()
    for payload in ({**BASE, "name": "leaked", "scope": FAKE["stripe"]},
                    {**BASE, "name": "leaked2", "password": "FAKEVALUE123"},
                    {**BASE, "name": "leaked3", "api_key": "FAKEVALUE123"},
                    {**BASE, "name": "leaked4", "access_token": "FAKEVALUE123"},
                    {**BASE, "name": "leaked5", "owner": FAKE["hex"]},
                    {**BASE, "name": FAKE["segmented"]},
                    {**BASE, "name": "leaked6", "system": FAKE["aws"]},
                    {**BASE, "name": "leaked7", "auth": {"secret": "FAKEVALUE123"}}):
        r = c.post("/credentials", json=payload)
        assert r.status_code == 422 and "refused" in r.json()["detail"], payload
    assert names() == []
    assert "FAKE" not in str(c.get("/export").json())
    # metadata lookalikes pass
    assert c.post("/credentials", json={**BASE, "password_enabled": "true"}).status_code == 200
    assert looks_like_secret("payments-api-key-prod") is None
    assert looks_like_secret("service-account-credentials-rotation") is None

def test_impossible_date_rejected_not_rolled_over():
    clear()
    r = c.post("/credentials", json={**BASE, "expiry": "2026-02-31"})
    assert r.status_code == 422 and "Impossible" in r.json()["detail"]
    assert names() == []
    assert c.post("/credentials", json={**BASE, "expiry": "2024-02-29"}).status_code == 200

def test_census_counts_and_scaled_coverage():
    clear()
    assert c.post("/credentials", json=BASE).status_code == 200
    assert c.post("/credentials", json={**BASE, "name": "orphan", "owner": "", "scope": "admin", "expiry": ""}).status_code == 200
    s = c.get("/summary", params={"today": "2027-01-01"}).json()
    assert s["active"] == 2 and s["by_owner"]["priya"] == 1 and s["by_owner"]["(ownerless)"] == 1
    assert {"ownerless", "admin-scope", "prod-no-expiry"} <= {f["rule"] for f in s["findings"]}
    # scaled: (15 ownerless + 15 admin + 10 prod-no-expiry) x 1/2 affected = 20
    assert s["coverage_score"] == 80 and sum(d["points"] for d in s["deductions"]) == 20

def test_coverage_never_saturates_by_census_size():
    def cred(i):
        return {"id": str(i), "name": f"k{i}", "type": "api-key", "owner": "", "system": "AWS",
                "env": "prod", "scope": "read", "created": "2026-01-01", "expiry": "2027-06-01",
                "last_used": "2026-12-30", "shared": 0, "status": "active", "sample": 0}
    assert coverage([cred(i) for i in range(100)], "2027-01-01")[0] == 85
    assert coverage([cred(i) for i in range(10000)], "2027-01-01")[0] == 85
    assert coverage([], "2027-01-01")[0] is None

def test_unknown_last_used_never_unused_revoked_excluded_non_admin():
    cred = {"id": "x", "name": "k", "type": "token", "owner": "a", "system": "AWS", "env": "prod",
            "scope": "non-admin read", "created": "2026-01-01", "expiry": "2027-06-01", "last_used": "",
            "shared": 0, "status": "active"}
    assert findings([cred], "2027-01-01") == []
    revoked = {**cred, "scope": "AdministratorAccess", "owner": "", "expiry": "2020-01-01", "status": "revoked"}
    assert findings([revoked], "2027-01-01") == []
    for s in ("non-admin", "not admin", "no admin access", "arn:aws:s3:::bucket/*", "*.example.com"):
        assert not is_admin_scope(s), s
    for s in ("*", "*:*", "s3:*", "admin", "AdministratorAccess", "root"):
        assert is_admin_scope(s), s

def test_expired_yesterday_vs_expires_tomorrow():
    cred = {"id": "x", "name": "k", "type": "token", "owner": "a", "system": "AWS", "env": "dev",
            "scope": "read", "created": "2026-01-01", "expiry": "2026-12-31", "last_used": "2026-12-30",
            "shared": 0, "status": "active"}
    assert "expired" in {f["rule"] for f in findings([cred], "2027-01-01")}
    rules = {f["rule"] for f in findings([{**cred, "expiry": "2027-01-02"}], "2027-01-01")}
    assert "expiring-soon" in rules and "expired" not in rules

def test_edit_in_place_dedupe_and_delete():
    clear()
    r = c.post("/credentials", json={**BASE, "owner": "", "expiry": "2020-01-01"})
    cred_id = r.json()["stored"]
    # re-post same name+system+env upserts instead of duplicating
    r2 = c.post("/credentials", json={**BASE, "owner": "priya"})
    assert r2.json()["action"] == "updated" and names() == ["payments-key"]
    # edit remediates in place, same id
    r3 = c.put(f"/credentials/{cred_id}", json={**BASE, "owner": "arun", "expiry": "2027-06-01"})
    assert r3.status_code == 200
    rows = c.get("/credentials").json()["credentials"]
    assert rows[0]["id"] == cred_id and rows[0]["owner"] == "arun"
    assert c.put("/credentials/missing", json=BASE).status_code == 404
    assert c.put(f"/credentials/{cred_id}", json={**BASE, "scope": FAKE["stripe"]}).status_code == 422
    assert c.delete(f"/credentials/{cred_id}").status_code == 200
    assert names() == []

def test_iam_credential_report_and_gcp_keys_import():
    clear()
    head = ("user,arn,user_creation_time,password_enabled,password_last_used,mfa_active,"
            "access_key_1_active,access_key_1_last_rotated,access_key_1_last_used_date,"
            "access_key_2_active,access_key_2_last_rotated,cert_1_active")
    csv_text = "\n".join([head,
        "alice,arn:aws:iam::123456789012:user/alice,2025-01-01T00:00:00+00:00,true,2026-12-20T00:00:00+00:00,false,true,2026-01-01T00:00:00+00:00,2026-12-01T00:00:00+00:00,false,N/A,false",
        "carol,arn:aws:iam::123456789012:user/carol,2025-01-01T00:00:00+00:00,false,N/A,false,false,N/A,N/A,false,N/A,false"])
    r = c.post("/credentials/import", json={"csv": csv_text}).json()
    assert r["format"] == "aws-iam-credential-report" and r["added"] == 2 and r["skipped"] == 1
    assert "alice console password" in names() and "alice access key 1" in names()
    kid = "0123456789abcdef0123456789abcdef01234567"
    r = c.post("/credentials/import", json={"keys": [{
        "name": f"projects/demo/serviceAccounts/sa@demo.iam.gserviceaccount.com/keys/{kid}",
        "validAfterTime": "2026-01-01T00:00:00Z", "validBeforeTime": "2027-06-01T00:00:00Z",
        "keyType": "USER_MANAGED"}]}).json()
    assert r["format"] == "gcp-service-account-keys" and r["added"] == 1
    assert kid not in str(c.get("/credentials").json())
    # downloaded key file (private_key present) refused + counted, never stored
    r = c.post("/credentials/import", json={"type": "service_account", "project_id": "demo",
        "private_key_id": kid, "private_key": "-----BEGIN FAKE PRIVATE KEY-----",
        "client_email": "sa@demo.iam.gserviceaccount.com"}).json()
    assert r["secret_rejected"] == 1 and r["added"] == 0
    assert "FAKE" not in str(c.get("/export").json())

def test_sample_purge_label_and_backup_round_trip():
    clear()
    r = c.post("/credentials/import", json={"credentials": [
        {**BASE, "name": "sample-key", "sample": True}]}).json()
    assert r["added"] == 1
    backup = c.get("/export").json()
    assert backup["sample"] is True and backup["credentials"][0]["sample"] == 1
    # first real import purges sample
    r = c.post("/credentials/import", json={"credentials": [BASE]}).json()
    assert r["purged_sample"] == 1 and names() == ["payments-key"]
    # sample never mixes back into real data
    r = c.post("/credentials/import", json=backup).json()
    assert r["dropped_sample"] == 1 and names() == ["payments-key"]
    # backup restore round-trip after clear-all; re-restore dedupes
    real_backup = c.get("/export").json()
    assert real_backup["sample"] is False
    clear()
    r = c.post("/credentials/import", json=real_backup).json()
    assert r["added"] == 1 and names() == ["payments-key"]
    r = c.post("/credentials/import", json=real_backup).json()
    assert r["updated"] == 1 and names() == ["payments-key"]
