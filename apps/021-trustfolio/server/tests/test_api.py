import os, tempfile
os.environ["TRUSTFOLIO_DB"] = tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)
def test_flow():
    assert c.get("/health").json()["app"] == "trustfolio"
    r = c.post("/items", json={"kind":"certification","title":"SOC 2","status":"published"})
    assert r.status_code == 409  # no evidence, cannot publish
    r = c.post("/items", json={"kind":"certification","title":"SOC 2","owner":"Security","status":"published","evidence_url":"https://example.com/soc2","expires":"2099-01-01"})
    assert r.status_code == 201
    c.post("/items", json={"kind":"control","title":"Old control","owner":"IT","status":"published","evidence_url":"https://example.com/x","expires":"2020-01-01"})
    items = c.get("/items").json()
    assert any(i["effective_status"]=="expired" for i in items)
    html = c.get("/export.html", params={"company":"<Acme>"}).text
    assert "&lt;Acme&gt;" in html and "SOC 2" in html and "Old control" not in html
    assert c.get("/readiness").json()["score"] == 50
    assert c.get("/status/Nope").status_code == 404
    assert len(c.get("/presets").json()) == 6
