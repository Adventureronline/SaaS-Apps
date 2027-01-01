import os

os.environ["DB_PATH"] = "/tmp/cloudbill-test.db"
try:
    os.remove("/tmp/cloudbill-test.db")
except OSError:
    pass

from fastapi.testclient import TestClient

from app.main import app

c = TestClient(app)
BASE = {"date": "2026-12-01", "provider": "AWS", "service": "EC2", "resource": "old"}


def test_flow():
    r = c.post("/rows", json={**BASE, "amount": 420, "utilization": 3})
    assert r.status_code == 200
    assert c.get("/health").json() == {"ok": True, "service": "cloudbill", "version": "0.3.0"}
    a = c.get("/attribution").json()
    assert a["total"] == 420 and len(a["findings"]) == 2
    assert c.delete("/rows/nope").status_code == 404


def test_invalid_rows_rejected():
    for bad in (
        {**BASE, "amount": -1},                       # negative charge
        {**BASE, "amount": 0},                        # zero charge
        {**BASE, "amount": 10, "utilization": 250},   # utilisation out of range
        {**BASE, "amount": 10, "date": "2026-02-30"},  # impossible date
        {**BASE, "amount": 10, "date": "01/12/2026"},  # non-ISO date
        {**BASE, "amount": 10, "currency": "dollars"},  # bad currency code
    ):
        assert c.post("/rows", json=bad).status_code == 422, bad


def test_partial_month_growth_and_grouped_findings():
    # Jan full: 31 x 100 dated rows. Feb partial: 10 x 120 (same resource).
    for d in range(1, 32):
        c.post("/rows", json={**BASE, "date": f"2027-01-{d:02d}", "resource": "vm-a",
                              "amount": 100, "team": "core", "product": "api", "env": "prod",
                              "utilization": 80, "ref": f"jan{d}"})
    for d in range(1, 11):
        for h in range(24):  # hourly line items, one idle resource
            c.post("/rows", json={**BASE, "date": f"2027-02-{d:02d}", "resource": "idle-vm",
                                  "amount": 5, "utilization": 3, "ref": f"{d}-{h}"})
    a = c.get("/attribution").json()
    assert a["coverage"]["partial"] is True
    assert a["coverage"]["covered_days"] == 10
    # Feb daily = 1200/10=120 vs Jan 3100/31=100 -> +20%
    assert abs(a["growth"] - 20) < 0.01
    idle = [f for f in a["findings"] if f["kind"] == "idle"]
    assert len(idle) == 1 and idle[0]["lines"] == 240
    assert idle[0]["monthly_equivalent"] == 1200 / 10 * 28
    assert "over 10 days" in idle[0]["text"]
    statuses = {x["resource"]: x["status"] for x in a["anomalies"]}
    assert statuses["idle-vm"] == "unknown"  # no prior-month data


def test_dedupe_edit_and_sample_clear():
    body = {**BASE, "date": "2027-03-01", "resource": "dup-vm", "amount": 50}
    first = c.post("/rows", json=body).json()
    again = c.post("/rows", json=body).json()
    assert again.get("duplicate") is True and again["id"] == first["id"]
    edited = c.put(f"/rows/{first['id']}", json={**body, "amount": 60}).json()
    assert edited["amount"] == 60
    assert c.put("/rows/nope", json=body).status_code == 404
    c.post("/rows", json={**body, "resource": "sample-vm", "sample": True})
    c.post("/rows", json={**body, "resource": "real-vm", "amount": 70})
    assert not any(r["resource"] == "sample-vm" for r in c.get("/rows").json())


def test_savings_actions_and_export_guard():
    act = c.post("/actions", json={"title": "=cmd", "owner": "ops",
                                   "expected_monthly": 420}).json()
    assert act["id"].startswith("act-")
    done = c.put(f"/actions/{act['id']}", json={
        "title": "=cmd", "owner": "ops", "status": "done",
        "expected_monthly": 420, "realised_monthly": None}).json()
    assert done["realised_monthly"] is None
    listing = c.get("/actions").json()
    assert listing["realised_unknown"] == 1  # unknown, never silently 0-counted
    assert c.post("/actions", json={"title": "x", "expected_monthly": -1}).status_code == 422
    assert c.post("/actions", json={"title": "x", "status": "bogus",
                                    "expected_monthly": 1}).status_code == 422
    csv_text = c.get("/export.csv").text
    assert "sample" in csv_text.splitlines()[0]


def test_azure_url_validation():
    ok = c.get("/rightsizing/azure-url",
               params={"sku": "Standard_D2s_v3", "region": "eastus"}).json()
    assert ok["url"].startswith("https://prices.azure.com/api/retail/prices?")
    assert "Standard_D2s_v3" in ok["url"]
    bad = c.get("/rightsizing/azure-url",
                params={"sku": "x' or 1 eq 1", "region": "eastus"})
    assert bad.status_code == 422
    from app.main import monthly_from_unit
    assert monthly_from_unit(0.1, "1 Hour") == 73
    assert monthly_from_unit(0.05, "1 GB/Month") is None
