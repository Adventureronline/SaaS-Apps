import os, tempfile
os.environ["OUTAGELEDGER_DB"]=tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from unittest.mock import patch
import httpx
from app.main import app, parse_status
c=TestClient(app)
def test_parse():
    assert parse_status({"status":{"indicator":"major","description":"Partial"}})==("major","Partial")
    assert parse_status({})[0]=="unknown"
def test_flow_impact_incident():
    r=c.post("/dependencies",json={"name":"OpenAI","status_url":"https://status.openai.com/api/v2/status.json","features":"AI chat,Embeddings"})
    assert r.status_code==201; dep=r.json()["id"]
    fake=httpx.Response(200,json={"status":{"indicator":"major","description":"Partial outage"}},request=httpx.Request("GET","https://x"))
    with patch("app.main.httpx.get",return_value=fake):
        chk=c.post(f"/dependencies/{dep}/check").json()
    assert chk["indicator"]=="major" and chk["incident_id"]
    imp=c.get("/impact").json(); assert imp["count"]==2
    res=c.post(f"/incidents/{chk['incident_id']}/resolve"); assert res.status_code==200
def test_unknown_never_operational_and_404():
    r=c.post("/dependencies",json={"name":"Bad","status_url":"https://invalid.example/status.json"})
    dep=r.json()["id"]
    with patch("app.main.httpx.get",side_effect=httpx.ConnectError("boom",request=httpx.Request("GET","https://x"))):
        assert c.post(f"/dependencies/{dep}/check").json()["indicator"]=="unknown"
    assert c.post("/dependencies/nope/check").status_code==404
    assert c.post("/dependencies",json={"name":"X","status_url":"http://x"}).status_code==422
