import os
os.environ["DATABASE_URL"]="sqlite:///:memory:"
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow():
 assert c.get("/health").json()["status"]=="ok"
 g=c.post("/grants",json={"app":"Slack","email":"gone@c.com","role":"member","mfa":False,"employment":"leaver","last_login":"2026-01-01"}).json()
 assert g["id"]
 f=c.get("/findings").json();assert f["high"]>=1 and any(x["kind"].startswith("Leaver") for x in f["findings"])
 assert c.post(f'/grants/{g["id"]}/review',json={"review":"revoke"}).json()["review"]=="revoke"
def test_bad_review():
 assert c.post("/grants/nope/review",json={"review":"revoke"}).status_code==404
 assert c.post("/grants/nope/review",json={"review":"whatever"}).status_code==422

def test_upsert_keeps_review_and_validation():
    g = c.post("/grants", json={"app": "GitHub", "email": "agency@x.io", "role": "owner",
                                "admin": True, "mfa": False, "external": True,
                                "last_login_known": False}).json()
    assert c.post(f'/grants/{g["id"]}/review', json={"review": "revoke"}).status_code == 200
    again = c.post("/grants", json={"app": "GitHub", "email": "Agency@x.io", "role": "owner",
                                    "admin": True, "mfa": True, "external": True,
                                    "last_login_known": False}).json()
    assert again["id"] == g["id"] and again["review"] == "revoke" and again["mfa"] is True
    assert len([x for x in c.get("/grants").json() if x["email"].lower() == "agency@x.io"]) == 1
    # No last-login column in the export -> unknown, not dormant.
    f = c.get("/findings").json()["findings"]
    assert not any("agency@x.io" in x["detail"] and x["kind"] == "Dormant 90d+" for x in f)
    assert c.post("/grants", json={"app": "X", "email": "a@b.c", "employment": "bogus"}).status_code == 422
    assert c.post("/grants", json={"app": "X", "email": "a@b.c", "last_login": "2026-02-31"}).status_code == 422
    assert c.post("/grants", json={"app": " ", "email": "a@b.c"}).status_code == 422

def test_deactivated_and_invited_single_low_finding():
    c.post("/grants", json={"app": "Okta", "email": "old@x.io", "admin": True, "mfa": False,
                            "external": True, "employment": "deactivated", "last_login": "2020-01-01"})
    c.post("/grants", json={"app": "Okta", "email": "new@x.io", "mfa": False, "employment": "invited"})
    f = c.get("/findings").json()["findings"]
    assert [x["kind"] for x in f if "old@x.io" in x["detail"]] == ["Deactivated/suspended account"]
    assert [x["kind"] for x in f if "new@x.io" in x["detail"]] == ["Pending invite"]
    assert f[0]["severity"] == "high"  # severity order preserved

def test_unknown_mfa_is_never_a_finding_and_version():
    assert c.get("/health").json()["version"] == "0.3.0"
    # No mfa field at all (export had no MFA column) -> unknown, not "No MFA".
    c.post("/grants", json={"app": "Zoom", "email": "owner@x.io", "role": "Owner",
                            "admin": True, "employment": "active", "last_login_known": False})
    f = c.get("/findings").json()
    assert not any("owner@x.io" in x["detail"] and "MFA" in x["kind"] for x in f["findings"])
    assert f["unknown"]["mfa"] >= 1
    # Inverse: explicit mfa=false IS a finding; revoked is never flagged.
    c.post("/grants", json={"app": "Zoom", "email": "nomfa@x.io", "admin": True, "mfa": False,
                            "employment": "active", "last_login_known": False})
    c.post("/grants", json={"app": "Zoom", "email": "revoked@x.io", "admin": True, "mfa": False,
                            "external": True, "employment": "revoked", "last_login": "2020-01-01"})
    f = c.get("/findings").json()["findings"]
    assert any("nomfa@x.io" in x["detail"] and x["kind"] == "Admin without MFA" for x in f)
    assert not any("revoked@x.io" in x["detail"] for x in f)

def test_leaver_cross_match_primary_only_and_exception_suppression():
    c.post("/grants", json={"app": "GitLab", "email": "gone2@x.io", "name": "Gone Two",
                            "role": "Owner", "admin": True, "mfa": False, "external": True,
                            "employment": "active", "last_login": "2020-01-01"})
    r = c.post("/leavers", json=[{"email": "gone2@x.io", "name": "Gone Two",
                                  "termination_date": "2026-11-01", "source": "BambooHR leaver export"}]).json()
    assert r["matched_grants"] >= 1
    f = [x for x in c.get("/findings").json()["findings"] if "gone2@x.io" in x["detail"]]
    assert [x["kind"] for x in f] == ["Leaver still has access"]  # no MFA/dormant/external pile-up
    # Re-posting leavers dedupes.
    assert c.post("/leavers", json=[{"email": "gone2@x.io", "termination_date": "2026-11-01"}]).json()["updated"] == 1
    # Accepted-risk exception suppresses until expiry; expired reappears.
    c.post("/grants", json={"app": "AWS", "email": "break@x.io", "role": "Admin", "admin": True,
                            "mfa": False, "employment": "active", "last_login_known": False,
                            "exception_reason": "break-glass", "exception_until": "2999-01-01"})
    body = c.get("/findings").json()
    assert any("break@x.io" in x["detail"] for x in body["suppressed"])
    assert not any("break@x.io" in x["detail"] for x in body["findings"])
    c.post("/grants", json={"app": "AWS", "email": "break@x.io", "role": "Admin", "admin": True,
                            "mfa": False, "employment": "active", "last_login_known": False,
                            "exception_reason": "break-glass", "exception_until": "2000-01-01"})
    body = c.get("/findings").json()
    assert any("break@x.io" in x["detail"] and "exception expired" in x["detail"] for x in body["findings"])

def test_sample_purge_and_unknown_reimport_keeps_known():
    c.post("/grants", json={"app": "Slack", "email": "demo@x.io", "sample": True, "mfa": False})
    c.post("/grants", json={"app": "Slack", "email": "real@x.io", "mfa": False,
                            "employment": "active", "last_login_known": False})
    emails = [g["email"] for g in c.get("/grants").json()]
    assert "demo@x.io" not in emails  # first real grant auto-clears SAMPLE
    # Re-import without MFA column (null) keeps the known mfa=false.
    again = c.post("/grants", json={"app": "Slack", "email": "real@x.io"}).json()
    assert again["mfa"] is False
