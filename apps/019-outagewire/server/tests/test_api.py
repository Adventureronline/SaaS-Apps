import os, tempfile
os.environ["OUTAGEWIRE_DB"]=tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from unittest.mock import patch
import httpx
from app.main import app, parse_status
c=TestClient(app)
def test_health_renamed():
    assert c.get("/health").json()=={"ok":True,"app":"outagewire"}
def test_parse():
    assert parse_status({"status":{"indicator":"major","description":"Partial"}})==("major","Partial")
    assert parse_status({})[0]=="unknown"
    assert parse_status({"status":{"indicator":" MAJOR ","description":" x "}})==("major","x")
    assert parse_status({"status":{"indicator":"operational"}})[0]=="none"
    assert parse_status({"status":{"indicator":"partial_outage"}})[0]=="major"
    assert parse_status({"status":{"indicator":"banana"}})[0]=="unknown"
    assert parse_status("<html>404</html>")[0]=="unknown"
    assert parse_status({"components":[{"status":"operational"},{"status":"major_outage"}]})[0]=="major"
def test_flow_impact_incident_and_dedupe():
    r=c.post("/dependencies",json={"name":"OpenAI","status_url":"https://status.openai.com/api/v2/status.json","features":"AI chat,Embeddings"})
    assert r.status_code==201; dep=r.json()["id"]
    def fake():
        return httpx.Response(200,json={"status":{"indicator":"major","description":"Partial outage"}},request=httpx.Request("GET","https://x"))
    with patch("app.main.httpx.get",side_effect=lambda *a,**k: fake()):
        chk=c.post(f"/dependencies/{dep}/check").json()
        assert chk["indicator"]=="major" and chk["incident_id"]
        # re-check while open: no duplicate incident
        assert c.post(f"/dependencies/{dep}/check").json()["incident_id"] is None
    imp=c.get("/impact").json(); assert imp["count"]==2
    res=c.post(f"/incidents/{chk['incident_id']}/resolve"); assert res.status_code==200
    # same title within 6h of the resolved one: still deduped
    with patch("app.main.httpx.get",side_effect=lambda *a,**k: fake()):
        assert c.post(f"/dependencies/{dep}/check").json()["incident_id"] is None
    assert len([i for i in c.get("/incidents").json() if i["dep_id"]==dep])==1
def test_validation():
    assert c.post("/dependencies",json={"name":"X","status_url":"http://x"}).status_code==422
    assert c.post("/dependencies",json={"name":"Page","status_url":"https://status.example.com/"}).status_code==422
    assert c.post("/dependencies",json={"name":"Creds","status_url":"https://user:pass@status.example.com/api/v2/status.json"}).status_code==422
    assert c.post("/dependencies",json={"name":"OpenAI","status_url":"https://other.example.com/api/v2/status.json"}).status_code==409
    assert c.post("/dependencies",json={"name":"Other","status_url":"https://status.openai.com/api/v2/status.json"}).status_code==409
def test_unknown_never_operational_timeout_and_404():
    r=c.post("/dependencies",json={"name":"Bad","status_url":"https://invalid.example.com/api/v2/status.json"})
    dep=r.json()["id"]
    with patch("app.main.httpx.get",side_effect=httpx.ConnectError("boom",request=httpx.Request("GET","https://x"))):
        assert c.post(f"/dependencies/{dep}/check").json()["indicator"]=="unknown"
    with patch("app.main.httpx.get",side_effect=httpx.ReadTimeout("slow",request=httpx.Request("GET","https://x"))):
        body=c.post(f"/dependencies/{dep}/check").json()
        assert body["indicator"]=="unknown" and "Timed out" in body["error"]
    html=httpx.Response(200,text="<html>nope</html>",request=httpx.Request("GET","https://x"))
    with patch("app.main.httpx.get",return_value=html):
        body=c.post(f"/dependencies/{dep}/check").json()
        assert body["indicator"]=="unknown" and "did not return JSON" in body["error"]
    assert c.post("/dependencies/nope/check").status_code==404

def test_parse_and_resolve_edges():
    assert parse_status({"status":"major"})[0]=="unknown"
    assert parse_status({"components":["junk",None,{"status":"banana"}]})[0]=="unknown"
    assert parse_status({"components":[{"status":"operational"}]})[0]=="none"
    incs=[i for i in c.get("/incidents").json() if i["resolved_at"]]
    assert incs, "flow test resolved an incident first"
    again=c.post(f"/incidents/{incs[0]['id']}/resolve").json()
    assert again["resolved_at"]==incs[0]["resolved_at"]  # idempotent, duration never extends
