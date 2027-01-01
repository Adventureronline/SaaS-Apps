"""DeadLetterDesk server tests: intake/classify/risk, HMAC verify (secret
never stored), guarded real replay via httpx MockTransport, Redis queue."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import time

import fakeredis
import httpx
import pytest
from fastapi.testclient import TestClient

from app import db
from app.logic import classify, duplicate_risk, validate_url, BlockedUrl
from app.main import create_app
from app.queue import enqueue_replay, process_one, queue_depth
from app.replay import run_replay


@pytest.fixture(autouse=True)
def public_dns(monkeypatch):
    """Deterministic DNS: example.com resolves public (sandbox resolvers may
    return benchmark-range addresses, which the SSRF guard rightly blocks)."""
    import socket
    real = socket.getaddrinfo

    def fake(host, port, *args, **kwargs):
        if host == "example.com":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.215.14", port or 443))]
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", fake)


@pytest.fixture()
def env(tmp_path):
    db_file = str(tmp_path / "desk.db")
    db.init_db(db_file)
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        if "fail500" in str(request.url):
            return httpx.Response(500, text="boom")
        if "redirect302" in str(request.url):
            return httpx.Response(302, headers={"Location": "https://example.com/elsewhere"})
        return httpx.Response(200, json={"received": True})

    client = TestClient(create_app(
        db_path=db_file, transport=httpx.MockTransport(handler),
        queue_client=fakeredis.FakeRedis(decode_responses=True)))
    return client, db_file, sent


def intake(client, **over):
    body = {"source": "Stripe", "event_type": "payment_intent.succeeded",
            "target_url": "https://example.com/billing",
            "payload": '{"id":"evt_1","amount":4999}',
            "headers": {"Content-Type": "application/json"},
            "last_status": 503, "last_error": ""}
    body.update(over)
    return client.post("/deliveries", json=body)


# --- classification / duplicate risk (mirrors app lib.ts) -------------------

def test_classify_kinds():
    assert classify(429)["kind"] == "retryable"
    assert classify(503)["kind"] == "retryable"
    assert classify(422)["kind"] == "permanent"
    assert classify(200)["kind"] == "permanent"
    assert classify(None, "timeout after 10s")["kind"] == "unknown"
    assert classify(None, "dns failure")["kind"] == "unknown"  # may have landed
    assert classify(None, "")["kind"] == "unknown"


def test_duplicate_risk_levels():
    payload = '{"ref":"main"}'
    assert duplicate_risk("inbox", None, "timeout", {}, payload)["level"] == "high"
    keyed = '{"idempotency_key":"k-1"}'
    assert duplicate_risk("inbox", None, "timeout", {}, keyed)["level"] == "elevated"
    assert duplicate_risk("inbox", 503, "", {}, payload)["level"] == "low"
    assert duplicate_risk("delivered", 200, "", {}, payload)["level"] == "high"


# --- intake -----------------------------------------------------------------

def test_intake_classifies_and_dedupes(env):
    client, _, _ = env
    r = intake(client)
    assert r.status_code == 201
    d = r.json()["delivery"]
    assert r.json()["created"] is True
    assert d["classification"]["kind"] == "retryable"
    assert d["duplicate_risk"]["level"] == "low"
    assert len(d["payload_sha256"]) == 64
    again = intake(client)
    assert again.json()["created"] is False
    assert again.json()["delivery"]["id"] == d["id"]
    assert len(client.get("/deliveries").json()["deliveries"]) == 1


def test_intake_redacts_credential_headers(env):
    client, db_file, _ = env
    r = intake(client, headers={"Authorization": "Bearer topsecret",
                                "Stripe-Signature": "t=1,v1=abc"})
    headers = r.json()["delivery"]["headers"]
    assert headers["Authorization"] == "[redacted]"
    assert headers["Stripe-Signature"] == "t=1,v1=abc"
    assert b"topsecret" not in open(db_file, "rb").read()


def test_intake_rejects_metadata_and_credential_urls(env):
    client, _, _ = env
    assert intake(client, target_url="http://169.254.169.254/latest").status_code == 422
    assert intake(client, target_url="https://user:pass@example.com/x").status_code == 422
    assert intake(client, target_url="ftp://example.com/x").status_code == 422


# --- signature verification ---------------------------------------------------

def _hmac(secret: str, msg: str) -> str:
    return hmac.new(secret.encode(), msg.encode(), hashlib.sha256).hexdigest()


def test_verify_github_and_stripe_secret_never_stored(env):
    client, db_file, _ = env
    payload = '{"id":"evt_1","amount":4999}'
    delivery_id = intake(client).json()["delivery"]["id"]
    secret = "whsec_test_secret_value"

    gh = client.post(f"/deliveries/{delivery_id}/verify", json={
        "provider": "github", "secret": secret,
        "signature_header": "sha256=" + _hmac(secret, payload)})
    assert gh.json()["ok"] is True
    bad = client.post(f"/deliveries/{delivery_id}/verify", json={
        "provider": "github", "secret": secret,
        "signature_header": "sha256=" + "0" * 64})
    assert bad.json()["ok"] is False

    t = int(time.time())
    stripe = client.post(f"/deliveries/{delivery_id}/verify", json={
        "provider": "stripe", "secret": secret,
        "signature_header": f"t={t},v1={_hmac(secret, f'{t}.{payload}')}"})
    assert stripe.json()["ok"] is True
    stale_t = t - 3600
    stale = client.post(f"/deliveries/{delivery_id}/verify", json={
        "provider": "stripe", "secret": secret,
        "signature_header": f"t={stale_t},v1={_hmac(secret, f'{stale_t}.{payload}')}"})
    assert stale.json()["ok"] is False and "window" in stale.json()["why"]

    assert secret not in gh.text and secret not in stripe.text
    assert secret.encode() not in open(db_file, "rb").read()


# --- replay -------------------------------------------------------------------

def test_replay_sends_exact_payload_and_marks_delivered(env):
    client, _, sent = env
    delivery_id = intake(client).json()["delivery"]["id"]
    r = client.post(f"/deliveries/{delivery_id}/replay", json={})
    assert r.status_code == 200
    d = r.json()["delivery"]
    assert d["state"] == "delivered" and d["last_status"] == 200
    assert sent[0].content == b'{"id":"evt_1","amount":4999}'
    # Second replay refused: already delivered.
    assert client.post(f"/deliveries/{delivery_id}/replay", json={}).status_code == 409


def test_high_duplicate_risk_gate(env):
    client, _, sent = env
    r = intake(client, source="GitHub", event_type="push",
               payload='{"ref":"refs/heads/main"}',
               last_status=None, last_error="timeout after 10s")
    d = r.json()["delivery"]
    assert d["classification"]["kind"] == "unknown"
    assert d["duplicate_risk"]["level"] == "high"
    blocked = client.post(f"/deliveries/{d['id']}/replay", json={})
    assert blocked.status_code == 409 and "DOUBLE-FRANK" in blocked.json()["detail"]
    assert sent == []
    ok = client.post(f"/deliveries/{d['id']}/replay",
                     json={"acknowledge_duplicate_risk": True})
    assert ok.status_code == 200 and ok.json()["delivery"]["state"] == "delivered"


def test_replay_failure_records_attempt(env):
    client, _, _ = env
    delivery_id = intake(client, target_url="https://example.com/fail500").json()["delivery"]["id"]
    r = client.post(f"/deliveries/{delivery_id}/replay", json={})
    d = r.json()["delivery"]
    assert d["state"] == "ready" and d["last_status"] == 500
    assert d["attempts"][-1]["status"] == 500


def test_ssrf_guards():
    with pytest.raises(BlockedUrl):
        validate_url("http://169.254.169.254/latest/meta-data")
    with pytest.raises(BlockedUrl):
        validate_url("http://metadata.google.internal/")
    with pytest.raises(BlockedUrl):
        validate_url("http://127.0.0.1:8000/admin")
    with pytest.raises(BlockedUrl):
        validate_url("https://user:pass@example.com/hook")
    assert validate_url("http://127.0.0.1:9000/hook", allow_local=True)
    assert validate_url("https://example.com/billing", resolve=False)


def test_replay_local_target_needs_opt_in(env):
    client, _, _ = env
    delivery_id = intake(client, target_url="http://127.0.0.1:9000/hook").json()["delivery"]["id"]
    assert client.post(f"/deliveries/{delivery_id}/replay", json={}).status_code == 422
    ok = client.post(f"/deliveries/{delivery_id}/replay", json={"allow_local": True})
    assert ok.status_code == 200


# --- queue --------------------------------------------------------------------

def test_queue_enqueue_and_worker_process(env):
    client, db_file, sent = env
    delivery_id = intake(client).json()["delivery"]["id"]
    r = client.post(f"/deliveries/{delivery_id}/replay/queue", json={})
    assert r.status_code == 202 and r.json()["queue_depth"] == 1
    assert client.get("/queue").json()["depth"] == 1

    fake = fakeredis.FakeRedis(decode_responses=True)
    enqueue_replay(fake, delivery_id)
    assert queue_depth(fake) == 1

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, text="ok")

    async def run(did, allow_local, ack=False):
        return await run_replay(db_file, did, allow_local=allow_local,
                                transport=httpx.MockTransport(handler))

    result = asyncio.run(process_one(fake, run, timeout=1))
    assert result["state"] == "delivered"
    assert queue_depth(fake) == 0


# --- advance pass -------------------------------------------------------------

def test_classify_408_425_3xx_and_dedupe_ids():
    assert classify(408)["kind"] == "retryable"
    assert classify(425)["kind"] == "retryable"
    assert classify(302)["kind"] == "permanent"
    assert "redirect" in classify(302)["why"]
    assert classify(None, "socket hang up")["kind"] == "unknown"
    # GitHub/Shopify delivery headers and numeric payload ids count as dedupe ids
    assert duplicate_risk("inbox", None, "timeout",
                          {"X-GitHub-Delivery": "d-1"}, "{}")["level"] == "elevated"
    assert duplicate_risk("inbox", None, "timeout", {},
                          '{"id":6123456789012}')["level"] == "elevated"


def test_stripe_secret_rotation_any_v1(env):
    client, _, _ = env
    payload = '{"id":"evt_1","amount":4999}'
    delivery_id = intake(client).json()["delivery"]["id"]
    t = int(time.time())
    good = _hmac("whsec_rot", f"{t}.{payload}")
    r = client.post(f"/deliveries/{delivery_id}/verify", json={
        "provider": "stripe", "secret": "whsec_rot",
        "signature_header": f"t={t},v1={'0' * 64},v1={good}"})
    assert r.json()["ok"] is True
    empty = client.post(f"/deliveries/{delivery_id}/verify", json={
        "provider": "stripe", "secret": "", "signature_header": f"t={t},v1={good}"})
    assert empty.status_code == 422


def test_intake_validation(env):
    client, _, _ = env
    assert intake(client, last_status=999).status_code == 422
    assert intake(client, payload="x" * 300_000).status_code == 413
    assert client.get("/deliveries?state=bogus").status_code == 422
    assert client.get("/deliveries?state=inbox").status_code == 200


def test_ssrf_ipv4_mapped():
    with pytest.raises(BlockedUrl):
        validate_url("http://[::ffff:169.254.169.254]/latest")
    with pytest.raises(BlockedUrl):
        validate_url("http://[::ffff:127.0.0.1]:8000/admin")
    assert validate_url("http://[::ffff:127.0.0.1]:9000/hook", allow_local=True)


def test_dead_letter_counts_replays_not_intake(env):
    client, db_file, _ = env
    delivery_id = intake(client, target_url="https://example.com/fail500").json()["delivery"]["id"]
    for i in range(4):
        d = client.post(f"/deliveries/{delivery_id}/replay", json={}).json()["delivery"]
        assert d["state"] == "ready", f"replay {i + 1} should not shelf yet"
    d = client.post(f"/deliveries/{delivery_id}/replay", json={}).json()["delivery"]
    assert d["state"] == "dead-letter"
    assert d["last_error"] == ""  # status present clears stale error


def test_claim_blocks_double_send(env):
    client, db_file, _ = env
    delivery_id = intake(client).json()["delivery"]["id"]
    assert db.claim_delivery(db_file, delivery_id) is True
    assert db.claim_delivery(db_file, delivery_id) is False
    # API replay while claimed -> 409, nothing sent
    assert client.post(f"/deliveries/{delivery_id}/replay", json={}).status_code == 409
    db.release_claim(db_file, delivery_id)
    assert client.post(f"/deliveries/{delivery_id}/replay", json={}).status_code == 200


def test_worker_rechecks_delivered_and_risk(env):
    import app.worker as worker
    client, db_file, sent = env
    # high-risk timeout parcel: worker must refuse without ack in the job
    r = intake(client, source="GitHub", event_type="push",
               payload='{"ref":"refs/heads/main"}',
               last_status=None, last_error="timeout after 10s")
    did = r.json()["delivery"]["id"]
    orig = worker.db.db_path
    worker.db.db_path = lambda: db_file
    try:
        with pytest.raises(RuntimeError, match="DOUBLE-FRANK"):
            asyncio.run(worker._run(did, False, False))
        # deliver it via API with ack, then a stale queued job must skip
        assert client.post(f"/deliveries/{did}/replay",
                           json={"acknowledge_duplicate_risk": True}).status_code == 200
        with pytest.raises(RuntimeError, match="already delivered"):
            asyncio.run(worker._run(did, False, True))
    finally:
        worker.db.db_path = orig


def test_replay_ignores_proxy_env(env, monkeypatch):
    # Bare IPv6 NO_PROXY entries crash httpx client init when trust_env is on,
    # and an env proxy would bypass the SSRF DNS guard. Replay must ignore both.
    monkeypatch.setenv("NO_PROXY", "localhost,::1,[::1]")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:9")
    client, _, sent = env
    delivery_id = intake(client).json()["delivery"]["id"]
    r = client.post(f"/deliveries/{delivery_id}/replay", json={})
    assert r.status_code == 200 and r.json()["delivery"]["state"] == "delivered"
    assert len(sent) == 1


# --- advance 0.3.0 -------------------------------------------------------------

def test_network_error_unknown_never_low_risk():
    for err in ("network error", "connection reset", "socket hang up", "fetch failed"):
        assert classify(None, err)["kind"] == "unknown"
        assert duplicate_risk("inbox", None, err, {}, "{}")["level"] == "high"
        assert duplicate_risk("inbox", None, err, {}, '{"id":"evt_1"}')["level"] == "elevated"


def test_3xx_replays_count_toward_dead_letter(env):
    client, _, _ = env
    delivery_id = intake(client, target_url="https://example.com/redirect302").json()["delivery"]["id"]
    for i in range(4):
        d = client.post(f"/deliveries/{delivery_id}/replay", json={}).json()["delivery"]
        assert d["state"] == "ready", f"302 replay {i + 1} should not shelf yet"
        assert d["last_status"] == 302
    d = client.post(f"/deliveries/{delivery_id}/replay", json={}).json()["delivery"]
    assert d["state"] == "dead-letter"  # 5th 302 shelves it — redirect never landed


def test_verify_shopify_slack_twilio_tamper_fails(env):
    import base64 as b64
    client, db_file, _ = env

    # Shopify: base64 HMAC-SHA256 of raw body
    body = '{"id":6123456789012,"total_price":"2499.00"}'
    did = intake(client, source="Shopify", event_type="orders/create", payload=body).json()["delivery"]["id"]
    good = "0ZzZ1imeFud+HJ4u56LMvGoIo/DBnOTOuaBlFB9HO9c="
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "shopify", "secret": "shpss_test_secret", "signature_header": good})
    assert r.json()["ok"] is True
    for secret, sig in (("wrong_secret", good), ("shpss_test_secret", b64.b64encode(b"x" * 32).decode())):
        r = client.post(f"/deliveries/{did}/verify", json={
            "provider": "shopify", "secret": secret, "signature_header": sig})
        assert r.json()["ok"] is False
    assert "shpss_test_secret" not in r.text
    assert b"shpss_test_secret" not in open(db_file, "rb").read()

    # Slack: v0 HMAC + timestamp window
    sbody = "token=abc&team_id=T1&text=hello"
    did = intake(client, source="Slack", event_type="slash", payload=sbody,
                 target_url="https://example.com/slack").json()["delivery"]["id"]
    t = int(time.time())
    sig = "v0=" + _hmac("slack_signing_secret", f"v0:{t}:{sbody}")
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "slack", "secret": "slack_signing_secret",
        "signature_header": sig, "timestamp": str(t)})
    assert r.json()["ok"] is True
    stale = t - 3600
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "slack", "secret": "slack_signing_secret",
        "signature_header": "v0=" + _hmac("slack_signing_secret", f"v0:{stale}:{sbody}"),
        "timestamp": str(stale)})
    assert r.json()["ok"] is False and "window" in r.json()["why"]
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "slack", "secret": "wrong", "signature_header": sig, "timestamp": str(t)})
    assert r.json()["ok"] is False
    assert b"slack_signing_secret" not in open(db_file, "rb").read()

    # Twilio: HMAC-SHA1 over URL + sorted params (payload is the form body)
    form = "MessageSid=SM123&MessageStatus=delivered&To=%2B919876543210&From=%2B14155552671"
    did = intake(client, source="Twilio", event_type="message.status", payload=form,
                 target_url="https://example.com/twilio/hook").json()["delivery"]["id"]
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "twilio", "secret": "twilio_auth_token_test",
        "signature_header": "HiBIgBNySNS3AZWpX0S34yr8lF8="})
    assert r.json()["ok"] is True
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "twilio", "secret": "wrong_token",
        "signature_header": "HiBIgBNySNS3AZWpX0S34yr8lF8="})
    assert r.json()["ok"] is False
    r = client.post(f"/deliveries/{did}/verify", json={
        "provider": "twilio", "secret": "twilio_auth_token_test",
        "signature_header": "HiBIgBNySNS3AZWpX0S34yr8lF8=",
        "url": "https://example.com/other"})
    assert r.json()["ok"] is False  # signed for a different URL
    assert b"twilio_auth_token_test" not in open(db_file, "rb").read()
