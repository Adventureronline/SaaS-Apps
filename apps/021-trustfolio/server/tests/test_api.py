import os, tempfile
os.environ["TRUSTFOLIO_DB"] = tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app, safe_href, publish_blockers, VERSION
c = TestClient(app)

def test_flow_and_gate():
    h = c.get("/health").json()
    assert h["app"] == "trustfolio" and h["version"] == "0.2.0" == VERSION
    r = c.post("/items", json={"kind":"certification","title":"SOC 2","status":"published","expires":"2099-01-01"})
    assert r.status_code == 409
    for bad in ["javascript:alert(1)", "data:text/html,<script>1</script>", "vbscript:x", "file:///etc/passwd"]:
        r = c.post("/items", json={"kind":"control","title":"Evil ctl","status":"published",
                                   "evidence_url":bad,"expires":"2099-01-01"})
        assert r.status_code == 409, bad
        assert safe_href(bad) is None
    assert safe_href("https://example.com/x") == "https://example.com/x"
    assert safe_href("https://user:pass@example.com/") is None
    for expires in ["", "garbage", "2099-02-30", "2020-01-01"]:
        r = c.post("/items", json={"kind":"certification","title":"Dated cert","status":"published",
                                   "evidence_url":"https://example.com/c","expires":expires})
        assert r.status_code == 409, expires
    r = c.post("/items", json={"kind":"certification","title":"SOC 2","owner":"Security","status":"published",
                               "evidence_url":"https://example.com/soc2","expires":"2099-01-01"})
    assert r.status_code == 201
    soc_id = r.json()["id"]
    r = c.post("/items", json={"kind":"certification","title":"SOC 2","owner":"Security","status":"published",
                               "evidence_url":"https://example.com/soc2","expires":"2099-01-01"})
    assert r.status_code == 409  # dedupe
    assert c.post("/items", json={"kind":"control","title":"Old control","owner":"IT","status":"draft",
                                  "evidence_url":"https://example.com/x","expires":"2020-01-01"}).status_code == 201
    assert c.post("/items", json={"kind":"control","title":"Bad date ctl","owner":"IT","status":"draft",
                                  "evidence_url":"javascript:alert(1)","expires":"whenever"}).status_code == 201
    items = c.get("/items").json()
    by_title = {i["title"]: i for i in items}
    assert by_title["Old control"]["effective_status"] == "expired"
    assert by_title["Bad date ctl"]["effective_status"] == "unknown-expiry"
    assert by_title["Bad date ctl"]["publish_blockers"]
    html = c.get("/export.html", params={"company":"<Acme>"}).text
    assert "&lt;Acme&gt;" in html and "SOC 2" in html
    assert "Old control" not in html and "Bad date ctl" not in html
    assert 'href="javascript:' not in html
    assert 'href="https://example.com/soc2"' in html and "Valid to 2099-01-01" in html
    assert c.get("/readiness").json()["score"] == 33
    assert c.get("/status/Nope").status_code == 404
    assert len(c.get("/presets").json()) == 6
    r = c.put(f"/items/{soc_id}", json={"kind":"certification","title":"SOC 2","owner":"Security",
                                        "status":"published","evidence_url":"","expires":"2099-01-01"})
    assert r.status_code == 409
    r = c.put(f"/items/{soc_id}", json={"kind":"certification","title":"SOC 2 Type II","owner":"Security",
                                        "status":"published","evidence_url":"https://example.com/soc2","expires":"2099-06-01"})
    assert r.status_code == 200 and r.json()["title"] == "SOC 2 Type II"
    assert c.put("/items/nope", json={"kind":"control","title":"Ghost ctl","status":"draft"}).status_code == 404
    assert publish_blockers({"title":"x","evidence_url":"https://e.com","expires":"2099-01-01"}) == []
