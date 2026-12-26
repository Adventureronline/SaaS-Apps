import os;os.environ["DB_PATH"]="/tmp/costledger-test.db"
try:os.remove("/tmp/costledger-test.db")
except:pass
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow():
 r=c.post("/rows",json={"date":"2026-12-01","provider":"AWS","service":"EC2","resource":"old","amount":420,"utilization":3});assert r.status_code==200
 a=c.get("/attribution").json();assert a["total"]==420 and len(a["findings"])==2
 assert c.delete("/rows/nope").status_code==404
 assert c.post("/rows",json={"date":"2026-12-01","provider":"AWS","service":"EC2","resource":"x","amount":-1}).status_code==422
