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
