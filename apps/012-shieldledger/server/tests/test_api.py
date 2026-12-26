import os,sys
os.environ["SQLITE_PATH"]="/tmp/shield-test.db"
sys.path.insert(0,"server")
from fastapi.testclient import TestClient
from app.main import app,compute
c=TestClient(app)
def test_health(): assert c.get("/health").json()["ok"]
def test_score(): assert compute([{"id":"mfa","status":"yes"},{"id":"backup","status":"partial"}])==22
def test_create_and_trend():
 r=c.post("/assessments",json={"controls":[{"id":"mfa","status":"yes"},{"id":"dmarc","status":"no"}]});assert r.status_code==200 and r.json()["gaps"][0]["id"]=="dmarc";assert c.get("/trend").status_code==200
def test_unknown(): assert c.post("/assessments",json={"controls":[{"id":"nope","status":"yes"}]}).status_code==422
