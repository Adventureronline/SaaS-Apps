import os,sys
os.environ["VENDORSCOPE_DB"]="/tmp/vendorscope-test.db"
sys.path.insert(0,os.path.join(os.path.dirname(__file__),".."))
from fastapi.testclient import TestClient
from app.main import app,score
c=TestClient(app)
def test_flow():
    r=c.post("/vendors",json={"name":"Stripe","domain":"stripe.com","owner":"Finance","reviewDue":"2027-06-01","evidence":[{"type":"SOC 2","expiry":"2027-06-01"}],"questionnaire":{"total":10,"answered":10},"dmarc":"reject","spf":True})
    assert r.status_code==201 and r.json()["score"]==100
    vid=r.json()["id"];assert c.get(f"/vendors/{vid}").status_code==200
    assert c.get("/vendors/nope").status_code==404
    assert c.post("/vendors",json={"name":"Bad","domain":"not a domain","reviewDue":"2027-01-01"}).status_code==422
def test_score_deductions():
    v={"reviewDue":"2020-01-01","evidence":[],"questionnaire":{"total":0,"answered":0},"owner":"","dmarc":"missing","spf":False,"subprocessors":[]}
    s=score(v);assert s["score"]<40 and len(s["reasons"])>=5
