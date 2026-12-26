import os
os.environ["DATABASE_URL"]="sqlite:///:memory:"
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow_overlap_and_notice():
    assert c.get("/health").json()["service"]=="spendledger"
    r=c.post("/subs",json={"tool":"Slack","vendor":"Salesforce","category":"Chat","owner":"IT","amount":750,"renewal":"2099-01-01"})
    assert r.status_code==201
    c.post("/subs",json={"tool":"Teams","vendor":"Microsoft","category":"Chat","owner":"","amount":6000,"cycle":"annual","renewal":"2099-01-01","notice_days":99999})
    i=c.get("/intelligence").json()
    assert i["monthly"]==1250.0
    assert i["overlaps"][0]["category"]=="Chat"
    assert any("no owner" in f for f in i["findings"])
def test_validation_and_delete():
    assert c.post("/subs",json={"tool":"X","amount":1,"cycle":"weekly"}).status_code==422
    assert c.delete("/subs/nope").status_code==404
def test_unknown_fx_excluded():
    c.post("/subs",json={"tool":"EuroTool","category":"Design","owner":"D","amount":100,"currency":"JPY","renewal":"2099-01-01"})
    i=c.get("/intelligence").json()
    assert "JPY" in i["unknown_fx"]
