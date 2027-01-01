import os, tempfile
os.environ["OUTAGEWIRE_DB"]=tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from unittest.mock import patch
import httpx
from app.main import app, parse_status, uptime_pct, mttr_min, parse_incidents, safe_https_url
c=TestClient(app)
def test_health_renamed():
    assert c.get("/health").json()=={"ok":True,"app":"outagewire","version":"0.3.0"}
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
    assert c.post("/dependencies",json={"name":"Page","status_url":"https://status.example.com/"}).status_code==201  # v0.3.0: base URL accepted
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


def test_ssrf_and_scheme_guard():
    for url in ["javascript:alert(1)","https://127.0.0.1/api/v2/status.json",
                "https://10.0.0.5/","https://169.254.169.254/latest/meta-data/",
                "https://metadata.google.internal/","https://localhost/",
                "https://[::1]/","https://foo.local/"]:
        assert c.post("/dependencies",json={"name":"Bad","status_url":url}).status_code==422, url
    assert safe_https_url("javascript:alert(1)")==""
    assert safe_https_url("https://status.example.com/i/1")=="https://status.example.com/i/1"
    # base URL accepted and normalised
    r=c.post("/dependencies",json={"name":"Sentry","status_url":"https://status.sentry.io","features":"Errors"})
    assert r.status_code==201 and r.json()["status_url"]=="https://status.sentry.io/api/v2/status.json"

def test_summary_components_incidents_history_dedupe():
    r=c.post("/dependencies",json={"name":"CompCo","status_url":"https://status.compco.example.com","features":"API feature","component_name":"API"})
    dep=r.json()["id"]
    summary={"status":{"indicator":"none","description":"All Systems Operational"},
      "components":[{"id":"c1","name":"API","status":"major_outage"},{"id":"c2","name":"Web","status":"operational"}],
      "incidents":[{"id":"abc","name":"API down","status":"investigating","impact":"major",
                    "started_at":"2026-12-01T10:00:00Z","shortlink":"javascript:alert(1)"}]}
    history={"incidents":[{"id":"abc","name":"API down","status":"resolved","impact":"major",
                    "started_at":"2026-12-01T10:00:00Z","resolved_at":"2026-12-01T11:00:00Z"},
                   {"id":"old","name":"Old","status":"resolved","impact":"minor",
                    "started_at":"2026-11-01T00:00:00Z","resolved_at":"2026-11-01T00:30:00Z"}]}
    def fake(url,*a,**k):
        payload=summary if "summary" in url else history
        return httpx.Response(200,json=payload,request=httpx.Request("GET",url))
    with patch("app.main.httpx.get",side_effect=fake):
        chk=c.post(f"/dependencies/{dep}/check").json()
        # overall green but mapped component down => effective major (inverse case)
        assert chk["indicator"]=="none" and chk["effective_indicator"]=="major"
        assert chk["worst_component_status"]=="major"
        assert chk["source_url"].endswith("/api/v2/summary.json")
        assert chk["incidents_added"]==2
        chk2=c.post(f"/dependencies/{dep}/check").json()
        assert chk2["incidents_added"]==0 and chk2["incidents_updated"]==2  # re-check dedupes
    incs=[i for i in c.get("/incidents").json() if i["dep_id"]==dep]
    # 2 vendor incidents + 1 synthetic open incident: mapped component is
    # still major while the vendor incident resolved, and re-check deduped it
    assert len(incs)==3
    synth=[i for i in incs if not i["external_id"]]
    assert len(synth)==1 and "API component major" in synth[0]["title"] and synth[0]["resolved_at"] is None
    abc=[i for i in incs if i["external_id"]=="abc"][0]
    assert abc["resolved_at"] is not None and abc["link"]==""  # javascript: link dropped
    assert abc["source_url"].endswith("incidents.json") and abc["checked_at"]
    imp=c.get("/impact").json()
    assert any(i["feature"]=="API feature" for i in imp["impacted"])

def test_time_weighted_uptime_and_mttr_validity():
    M=60000
    chk=lambda at,ind:{"at":at,"indicator":ind}
    # 9 quick none then 90m major: 10/100=10.0, not count-weighted 90
    checks=[chk(k*M,"none") for k in range(9)]+[chk(10*M,"major")]
    assert uptime_pct(checks,100*M)[0]==10.0
    assert uptime_pct([chk(0,"none"),chk(10*M,"unknown"),chk(20*M,"major")],30*M)[0]==50.0
    assert uptime_pct([],100*M)[0] is None
    assert uptime_pct([chk(0,"unknown")],100*M)[0] is None
    assert uptime_pct([chk(99*M+30000,"none")],100*M)[0] is None  # insufficient observed
    now=100000000
    inc=lambda s,r:{"started_at":s,"resolved_at":r}
    assert mttr_min([inc(0,60*M),inc(0,120*M),inc(0,None)],now)==90
    assert mttr_min([inc(now+1,now+2)],now) is None      # future excluded
    assert mttr_min([inc(5000,1000)],now) is None        # reversed excluded
    m=c.get("/metrics").json()
    assert m["version"]=="0.3.0" and "mttr_min" in m and m["dependencies"]

def test_edit_and_backup_roundtrip():
    deps=c.get("/dependencies").json()
    sentry=[d for d in deps if d["name"]=="Sentry"][0]
    r=c.patch(f"/dependencies/{sentry['id']}",json={"name":"Sentry","status_url":"https://status.sentry.io",
        "features":"Errors,Releases","owner":"Platform","criticality":"critical","component_name":"Ingest"})
    assert r.status_code==200 and r.json()["component_name"]=="Ingest"
    assert c.patch("/dependencies/nope",json={"name":"Xy","status_url":"https://x.example.com"}).status_code==404
    backup=c.get("/backup").json()
    assert backup["app"]=="outagewire" and backup["app_version"]=="0.3.0" and backup["contains_sample"] is False
    before=len(c.get("/incidents").json())
    imp=c.post("/backup/import",json=backup).json()
    assert imp["incidents_added"]==0  # re-import dedupes by external id
    assert len(c.get("/incidents").json())==before
    hostile=c.post("/backup/import",json={"app":"outagewire","dependencies":[
        {"id":"e","name":"Evil","status_url":"javascript:alert(1)"},
        {"id":"p","name":"Priv","status_url":"https://169.254.169.254/api/v2/status.json"}],
        "incidents":[]}).json()
    assert hostile["dependencies"]==0 and hostile["skipped"]==2
    incs=c.get("/incidents").json()
    if incs:
        r=c.patch(f"/incidents/{incs[0]['id']}",json={"note":"edited note","impact":"minor"})
        assert r.status_code==200 and r.json()["note"]=="edited note"
