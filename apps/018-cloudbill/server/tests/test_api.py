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
    assert c.get("/health").json() == {"ok": True, "service": "cloudbill"}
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
