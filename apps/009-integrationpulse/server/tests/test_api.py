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


@pytest.mark.parametrize("url", [
    "http://[::ffff:127.0.0.1]/admin",          # IPv4-mapped loopback
    "http://[::ffff:169.254.169.254]/",         # IPv4-mapped metadata
    "http://[fd00:ec2::254]/",                  # IPv6 metadata
    "http://foo.localhost:8000/",               # localhost subdomain
    "http://localhost./",                       # trailing dot
    "http://0.0.0.0/",                          # this-host
    "http://0.0.0.1/",                          # 0.0.0.0/8
    "http://2130706433/",                       # decimal loopback
    "http://0177.0.0.1/",                       # octal loopback
    "http://[fe80::1]/",                        # link-local
])
def test_ssrf_blocked_forms(client, url):
    resp = client.post("/integrations", json={"name": "x", "url": url})
    assert resp.status_code == 422, url


def test_metadata_blocked_even_with_allow_local():
    for url in ("http://[::ffff:169.254.169.254]/", "http://[fd00:ec2::254]/"):
        with pytest.raises(BlockedUrl):
            validate_url(url, allow_local=True)


def test_classify_429_expected_is_up():
    assert classify(429, 429, 50, 2000, True)[0] == "up"
    assert classify(405, 405, 50, 2000, True)[0] == "up"


@pytest.mark.anyio
async def test_run_check_429_retry_after_and_head405_expected():
    def throttled(request):
        return httpx.Response(429, headers={"retry-after": "30"})
    result = await run_check({"url": "https://example.com/"},
                             transport=httpx.MockTransport(throttled))
    assert result["state"] == "degraded" and "retry after 30s" in result["error"]

    def head405(request):
        return httpx.Response(405)
    result = await run_check({"url": "https://example.com/", "method": "HEAD",
                              "expected": 405},
                             transport=httpx.MockTransport(head405))
    assert result["state"] == "up"


@pytest.mark.anyio
async def test_run_check_body_cap_and_keyword_beyond_cap():
    def handler(request):
        return httpx.Response(200, content=b"x" * 200_000 + b"needle")
    result = await run_check({"url": "https://example.com/", "keyword": "needle"},
                             transport=httpx.MockTransport(handler))
    # Keyword past the 64 KB cap is honestly reported missing, not buffered.
    assert result["state"] == "degraded" and "keyword" in result["error"]


def test_incident_streak_ignores_degraded_and_429(client):
    item = client.post("/integrations", json={
        "name": "x", "url": "https://example.com/"}).json()
    seq = [("down", 503), ("down", 503), ("degraded", 429), ("down", 503)]
    for state, status in seq:
        db.record_check(item["id"], {"state": state, "status": status,
                                     "error": f"HTTP {status}"})
    incidents = client.get("/incidents", params={"integration_id": item["id"]}).json()
    assert len(incidents) == 1 and incidents[0]["closed_at"] is None
    # Recovery: up, degraded (neutral), up -> closes at confirming success.
    for state, status in [("up", 200), ("degraded", 200), ("up", 200)]:
        db.record_check(item["id"], {"state": state, "status": status,
                                     "latency_ms": 100})
    incidents = client.get("/incidents", params={"integration_id": item["id"]}).json()
    assert incidents[0]["closed_at"] is not None
    assert incidents[0]["closed_at"] >= incidents[0]["opened_at"]


def test_uptime_excludes_429_minutes(client):
    item = client.post("/integrations", json={
        "name": "x", "url": "https://example.com/", "interval_min": 1}).json()
    import time as _t
    now = int(_t.time() * 1000)
    for at, state, status in [(now - 180_000, "up", 200),
                              (now - 120_000, "degraded", 429),
                              (now - 60_000, "degraded", 200),
                              (now, "up", 200)]:
        db.record_check(item["id"], {"at": at, "state": state, "status": status,
                                     "latency_ms": 100})
    up = client.get(f"/integrations/{item['id']}/uptime",
                    params={"hours": 1}).json()
    assert up["checks"] == 3
    # up 60s + slow-degraded 60s counted, 429 minute credited to nobody,
    # final up has ~0 elapsed: ~50%.
    assert 40 <= up["uptime_pct"] <= 60


def test_api_bounds(client):
    assert client.post("/integrations", json={
        "name": "x", "url": "https://example.com/", "expected": 99}).status_code == 422
    assert client.post("/integrations", json={
        "name": "", "url": "https://example.com/"}).status_code == 422
    item = client.post("/integrations", json={
        "name": "x", "url": "https://example.com/"}).json()
    assert client.get(f"/integrations/{item['id']}/uptime",
                      params={"hours": -1}).status_code == 422
    assert client.get(f"/integrations/{item['id']}/history",
                      params={"limit": -1}).status_code == 422


@pytest.mark.anyio
async def test_queue_malformed_job_dropped():
    fake = fakeredis.FakeRedis(decode_responses=True)
    fake.rpush("integrationpulse:checks", "not json")
    fake.rpush("integrationpulse:checks", '{"nope": 1}')

    async def fake_run(integration_id):
        return {"integration_id": integration_id, "state": "up"}

    assert await process_one(fake, fake_run, timeout=1) is None
    assert await process_one(fake, fake_run, timeout=1) is None
    assert queue_depth(fake) == 0
