import os
os.environ["DATABASE_URL"]="sqlite:///:memory:"
# fresh in-memory per import; use TestClient
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow():
 assert c.get("/health").json()["status"]=="ok"
 j=c.post("/jobs",json={"name":"DB nightly","source":"db1","rto_target_min":240}).json();assert j["id"]
 assert c.get("/coverage").json()["pct"]==0
 d=c.post("/drills",json={"job_id":j["id"],"result":"pass","rto_actual_min":90,"rpo_actual_min":600,"checksum_ok":True});assert d.status_code==201
 cov=c.get("/coverage").json();assert cov["verified"]==1 and cov["pct"]==100
def test_bad_drill():
 assert c.post("/drills",json={"job_id":"nope","result":"pass","rto_actual_min":1,"rpo_actual_min":1}).status_code==404
def test_hash():
 r=c.post("/hash?expected=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",files={"file":("b.bin",b"abc")}).json()
 assert r["sha256"].startswith("ba7816") and r["match"] is True and r["size"]==3
