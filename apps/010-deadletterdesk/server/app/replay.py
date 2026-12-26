"""Real replay: POST the exact stored payload with httpx, SSRF-guarded.

Redirects are not followed (a redirect target would bypass the guard).
Timeout/network errors record status=None — outcome unknown, never 'failed'.
"""
from __future__ import annotations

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
    headers = {k: v for k, v in delivery["headers"].items()
               if k.lower() not in SENSITIVE_HEADERS and v != "[redacted]"}
    headers.setdefault("Content-Type", "application/json")
    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SEC, follow_redirects=False,
                                     transport=transport) as client:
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
                                 note=f"replay network error: {type(exc).__name__}")
