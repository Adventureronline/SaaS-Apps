import os

os.environ["QUEUE_BACKEND"] = "fake"

import fakeredis
import httpx
import pytest
from fastapi.testclient import TestClient

from app import db
from app.checker import classify, run_check
from app.guards import BlockedUrl, validate_url
from app.main import app
from app.queue import enqueue_check, process_one, queue_depth


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "test.db"))
    db.init_db()
    with TestClient(app) as c:
        yield c


def test_health(client):
    assert client.get("/health").json()["status"] == "ok"


def test_integration_crud(client):
    created = client.post("/integrations", json={
        "name": "GitHub Status", "provider": "GitHub",
        "url": "https://www.githubstatus.com/api/v2/status.json",
        "keyword": "indicator", "owner": "Platform", "criticality": "critical",
    })
    assert created.status_code == 201
    item = created.json()
    assert client.get(f"/integrations/{item['id']}").json()["name"] == "GitHub Status"
    assert len(client.get("/integrations").json()) == 1
    updated = client.put(f"/integrations/{item['id']}", json={
        "name": "GH Status", "url": item["url"]})
    assert updated.json()["name"] == "GH Status"
    assert client.delete(f"/integrations/{item['id']}").status_code == 204
    assert client.get(f"/integrations/{item['id']}").status_code == 404


@pytest.mark.parametrize("url", [
    "http://169.254.169.254/latest/meta-data/",
    "http://metadata.google.internal/",
    "http://127.0.0.1:8000/admin",
    "http://10.0.0.5/internal",
    "https://user:pass@example.com/",
    "ftp://example.com/",
])
def test_ssrf_blocked(client, url):
    resp = client.post("/integrations", json={"name": "x", "url": url})
    assert resp.status_code == 422


def test_allow_local_opt_in():
    validate_url("http://127.0.0.1:9000/health", allow_local=True)
    with pytest.raises(BlockedUrl):  # metadata stays blocked even with opt-in
        validate_url("http://169.254.169.254/", allow_local=True)


def test_classify_mirrors_app():
    assert classify(200, 200, 100, 2000, True)[0] == "up"
    assert classify(503, 200, 100, 2000, True)[0] == "down"
    assert classify(429, 200, 100, 2000, True)[0] == "degraded"
    assert classify(200, 200, 3000, 2000, True)[0] == "degraded"
    assert classify(200, 200, 100, 2000, False)[0] == "degraded"
    assert classify(None, 200, None, 2000, True, "timeout")[0] == "down"


@pytest.mark.anyio
async def test_run_check_with_mock_transport():
    def handler(request):
        return httpx.Response(200, json={"status": {"indicator": "none"}})
    result = await run_check(
        {"url": "https://example.com/status.json", "keyword": "indicator"},
        transport=httpx.MockTransport(handler))
    assert result["state"] == "up" and result["status"] == 200


@pytest.mark.anyio
async def test_redirect_to_metadata_blocked():
    def handler(request):
        return httpx.Response(302, headers={"location": "http://169.254.169.254/"})
    result = await run_check({"url": "https://example.com/"},
                             transport=httpx.MockTransport(handler))
    assert result["state"] == "unknown" and "blocked" in result["error"]


def test_incident_opens_after_3_down_closes_after_2_up(client):
    item = client.post("/integrations", json={
        "name": "x", "url": "https://example.com/"}).json()
    for _ in range(3):
        db.record_check(item["id"], {"state": "down", "status": 503, "error": "HTTP 503"})
    incidents = client.get("/incidents", params={"integration_id": item["id"]}).json()
    assert len(incidents) == 1 and incidents[0]["closed_at"] is None
    for _ in range(2):
        db.record_check(item["id"], {"state": "up", "status": 200, "latency_ms": 120})
    incidents = client.get("/incidents", params={"integration_id": item["id"]}).json()
    assert incidents[0]["closed_at"] is not None
    uptime = client.get(f"/integrations/{item['id']}/uptime").json()
    assert uptime["checks"] == 5 and uptime["uptime_pct"] is not None
    assert len(client.get(f"/integrations/{item['id']}/history").json()) == 5


@pytest.mark.anyio
async def test_queue_enqueue_and_process():
    fake = fakeredis.FakeRedis(decode_responses=True)
    assert enqueue_check(fake, "abc") == 1
    assert queue_depth(fake) == 1

    async def fake_run(integration_id):
        return {"integration_id": integration_id, "state": "up"}

    result = await process_one(fake, fake_run, timeout=1)
    assert result == {"integration_id": "abc", "state": "up"}
    assert queue_depth(fake) == 0


def test_enqueue_endpoint(client):
    item = client.post("/integrations", json={
        "name": "x", "url": "https://example.com/"}).json()
    resp = client.post(f"/integrations/{item['id']}/enqueue")
    assert resp.status_code == 202 and resp.json()["queued"] == item["id"]


@pytest.fixture()
def anyio_backend():
    return "asyncio"
