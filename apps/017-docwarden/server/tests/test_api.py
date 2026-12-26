from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow_and_approve_gate():
    assert c.get("/health").json()["service"]=="docwarden"
    r=c.post("/documents",json={"title":"Copilot Model Card","type":"Model Card","system":"Copilot","owner":"ML","expiry":"2027-12-31"})
    assert r.status_code==201;did=r.json()["id"]
    assert c.post(f"/documents/{did}/approve").status_code==409  # no evidence/approver
    r2=c.post("/documents",json={"title":"Copilot DPIA","type":"DPIA","system":"Copilot","owner":"DPO","approver":"Legal","evidence":"https://example.com/dpia","expiry":"2027-12-31"})
    assert c.post(f"/documents/{r2.json()['id']}/approve").json()["status"]=="approved"
    g=c.get("/gaps").json();assert g["total"]==5 and g["have"]==1 and g["coverage_pct"]==20
    assert any("Human Oversight Plan" in x["detail"] for x in g["gaps"])
def test_404_and_frameworks():
    assert c.post("/documents/nope/approve").status_code==404
    assert "EU AI Act" in c.get("/frameworks").json()
