"""Real replay: POST the exact stored payload with httpx, SSRF-guarded.

Redirects are not followed (a redirect target would bypass the guard).
Timeout/network errors record status=None — outcome unknown, never 'failed'.
"""
from __future__ import annotations

import os
import time

import httpx

from . import db
from .logic import SENSITIVE_HEADERS, validate_url

TIMEOUT_SEC = 10.0


async def run_replay(db_path: str | None, delivery_id: str, allow_local: bool = False,
                     transport: httpx.AsyncBaseTransport | None = None) -> dict:
    delivery = db.get_delivery(db_path, delivery_id)
    if delivery is None:
        raise KeyError(delivery_id)
    validate_url(delivery["target_url"], allow_local=allow_local)  # raises BlockedUrl
    if not db.claim_delivery(db_path, delivery_id):
        raise RuntimeError("delivery already delivered or a replay is already in flight")
    hop_by_hop = {"host", "content-length", "connection", "transfer-encoding"}
    headers = {k: v for k, v in delivery["headers"].items()
               if k.lower() not in SENSITIVE_HEADERS
               and k.lower() not in hop_by_hop and v != "[redacted]"}
    headers.setdefault("Content-Type", "application/json")
    started = time.monotonic()
    try:
        # Direct send by default: an env proxy would resolve DNS itself and
        # bypass the SSRF guard (and malformed NO_PROXY entries crash httpx
        # init). REPLAY_TRUST_ENV=1 opts into proxy env for networks that
        # require one, accepting that weaker guard.
        async with httpx.AsyncClient(
                timeout=TIMEOUT_SEC, follow_redirects=False, transport=transport,
                trust_env=os.environ.get("REPLAY_TRUST_ENV") == "1") as client:
            resp = await client.post(delivery["target_url"],
                                     content=delivery["payload"].encode(),
                                     headers=headers)
        latency = int((time.monotonic() - started) * 1000)
        note = f"replay -> {resp.status_code}: {resp.text[:200]}"
        return db.record_attempt(db_path, delivery_id, status=resp.status_code,
                                 latency_ms=latency, note=note)
    except httpx.TimeoutException:
        latency = int((time.monotonic() - started) * 1000)
        return db.record_attempt(db_path, delivery_id, status=None, latency_ms=latency,
                                 note="replay timeout — outcome unknown, may have landed")
    except httpx.HTTPError as exc:
        latency = int((time.monotonic() - started) * 1000)
        return db.record_attempt(db_path, delivery_id, status=None, latency_ms=latency,
                                 note=f"replay network error: {type(exc).__name__} — outcome unknown, may have landed")
    except BaseException:
        db.release_claim(db_path, delivery_id)
        raise
