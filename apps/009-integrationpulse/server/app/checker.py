"""Outbound health check + classification, mirroring src/lib.ts classify()."""
from __future__ import annotations

import os
import time

import httpx

from .guards import BlockedUrl, validate_url

BODY_CAP = 64 * 1024
MAX_REDIRECTS = 3


def classify(status, expected, latency_ms, slow_ms, keyword_ok, err=""):
    if err:
        return "down", err
    if status is None:
        return "unknown", "no response"
    if status == 429:
        return "degraded", "throttled (HTTP 429) — not counted as down"
    if status != expected:
        return "down", f"HTTP {status}, expected {expected}"
    if not keyword_ok:
        return "degraded", "expected keyword missing in body"
    if latency_ms is not None and latency_ms > slow_ms:
        return "degraded", f"slow: {latency_ms}ms > {slow_ms}ms"
    return "up", ""


async def run_check(integration: dict, transport: httpx.AsyncBaseTransport | None = None) -> dict:
    """Fetch the integration URL with SSRF guards on every redirect hop."""
    url = integration["url"]
    method = integration.get("method", "GET")
    expected = integration.get("expected", 200)
    keyword = integration.get("keyword", "")
    slow_ms = integration.get("slow_ms", 2000)
    allow_local = bool(integration.get("allow_local"))
    timeout = min(integration.get("timeout_ms", 8000), 20_000) / 1000

    started = time.monotonic()
    status = None
    body = ""
    error = ""
    try:
        validate_url(url, allow_local=allow_local)
        # Ambient proxy env must not silently reroute guarded checks;
        # opt in explicitly with CHECK_USE_PROXY=1 (corporate egress).
        async with httpx.AsyncClient(
                timeout=timeout, follow_redirects=False,
                trust_env=os.environ.get("CHECK_USE_PROXY") == "1",
                transport=transport) as client:
            current = url
            for _ in range(MAX_REDIRECTS + 1):
                resp = await client.request(method, current)
                if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("location"):
                    current = str(httpx.URL(current).join(resp.headers["location"]))
                    validate_url(current, allow_local=allow_local)  # re-guard each hop
                    continue
                status = resp.status_code
                if method == "GET":
                    body = resp.content[:BODY_CAP].decode("utf-8", "replace")
                break
            else:
                error = "too many redirects"
    except BlockedUrl as exc:
        return {"at": int(time.time() * 1000), "state": "unknown", "latency_ms": None,
                "status": None, "error": f"blocked: {exc}"}
    except httpx.TimeoutException:
        error = "timeout"
    except (httpx.HTTPError, httpx.InvalidURL) as exc:
        error = f"network: {exc.__class__.__name__}"

    latency_ms = int((time.monotonic() - started) * 1000)
    keyword_ok = (keyword in body) if (keyword and method == "GET") else True
    state, message = classify(status, expected, latency_ms, slow_ms, keyword_ok, error)
    if status in (405, 501) and method == "HEAD":
        state, message = "degraded", f"HTTP {status} for HEAD — try GET"
    return {"at": int(time.time() * 1000), "state": state,
            "latency_ms": latency_ms if status is not None else None,
            "status": status, "error": message}
