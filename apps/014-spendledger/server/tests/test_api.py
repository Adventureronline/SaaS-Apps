import os
from datetime import date,timedelta
os.environ["DATABASE_URL"]="sqlite:///:memory:"
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_flow_overlap_and_notice():
    assert c.get("/health").json()["service"]=="spendscope"
    r=c.post("/subs",json={"tool":"Slack","vendor":"Salesforce","category":"Chat","owner":"IT","amount":750,"seats":50,"renewal":"2099-01-01"})
    assert r.status_code==201
    c.post("/subs",json={"tool":"Teams","vendor":"Microsoft","category":"chat","owner":"","amount":6000,"cycle":"annual","seats":50,"renewal":"2099-01-01","notice_days":99999})
    i=c.get("/intelligence").json()
    assert i["monthly"]==1250.0
    # Per-seat overlap: Slack $15/seat, Teams $10/seat -> keeper $500, save $750.
    chat=[o for o in i["overlaps"] if o["category"].lower()=="chat"][0]
    assert chat["basis"]=="per-seat" and chat["save_if_one"]==750.0 and chat["keeper_monthly"]==500.0
    assert any("no owner" in f for f in i["findings"])
    assert "SAMPLE RATES" in i["fx"]  # default rates labelled, never passed off as live
    assert len(i["forecast"])==12 and len(i["renewals"])==2
def test_validation_and_delete():
    assert c.post("/subs",json={"tool":"X","amount":1,"cycle":"weekly"}).status_code==422
    assert c.post("/subs",json={"tool":"X","amount":0}).status_code==422
    assert c.post("/subs",json={"tool":"X","amount":1,"renewal":"bogus"}).status_code==422
    assert c.delete("/subs/nope").status_code==404
def test_unknown_fx_excluded_and_forecast_lump():
    c.post("/subs",json={"tool":"EuroTool","category":"Design","owner":"D","amount":100,"currency":"JPY","renewal":"2099-01-01"})
    soon=(date.today()+timedelta(days=20)).isoformat()
    c.post("/subs",json={"tool":"AnnualTool","category":"CRM","owner":"D","amount":1200,"cycle":"annual","renewal":soon})
    i=c.get("/intelligence").json()
    assert "JPY" in i["unknown_fx"]
    # The $1,200 annual lump lands once in the next 12 months (monthly tools add on top).
    assert max(f["total"] for f in i["forecast"])>=1200
    supplied=c.get("/intelligence",params={"eur":0.9}).json()
    assert supplied["fx"]=="caller-supplied rates"
