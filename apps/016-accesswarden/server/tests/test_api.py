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
