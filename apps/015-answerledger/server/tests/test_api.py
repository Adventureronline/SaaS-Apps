import os,tempfile
os.environ["SQLITE_PATH"]=tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow():
 assert c.get("/health").json()["ok"]
 a=c.post("/answers",json={"topic":"Encryption at rest","answer":"AES-256","evidence":"https://example.com/e","approved_by":"CISO","expires_at":"2027-01-01","keywords":"encryption rest aes256 data"}).json()
 c.post("/answers",json={"topic":"Incident response","answer":"old","approved_by":"CISO","expires_at":"2020-01-01","keywords":"incident response breach"})
 q1=c.post("/questions",json={"text":"Is data encrypted at rest?"}).json()["id"]
 q2=c.post("/questions",json={"text":"Do you hold ISO 27001 certification?"}).json()["id"]
 q3=c.post("/questions",json={"text":"incident response breach plan?"}).json()["id"]
 c.post("/match")
 qs={q["id"]:q for q in c.get("/questions").json()}
 assert qs[q1]["status"]=="matched" and qs[q1]["answer_id"]==a["id"]
 assert qs[q2]["status"]=="gap" and qs[q3]["status"]=="gap"  # expired never matched
 assert c.post(f"/questions/{q1}/approve").json()["status"]=="approved"
 assert c.post(f"/questions/{q2}/approve").status_code==409
 assert len(c.get("/stale").json())==1 and len(c.get("/gaps").json())==2
