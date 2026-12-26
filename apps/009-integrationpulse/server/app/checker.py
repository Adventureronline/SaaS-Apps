"""Outbound health check + classification, mirroring src/lib.ts classify()."""
from __future__ import annotations

import asyncio
import os
import re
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
    if status == 429 and expected != 429:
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
    slow_ms = max(integration.get("slow_ms", 2000), 0)
    allow_local = bool(integration.get("allow_local"))
    timeout = min(max(integration.get("timeout_ms", 8000), 1000), 20_000) / 1000

    started = time.monotonic()
    status = None
    body = ""
    error = ""
    retry_after = None
    try:
        validate_url(url, allow_local=allow_local)
        # Ambient proxy env must not silently reroute guarded checks;
        # opt in explicitly with CHECK_USE_PROXY=1 (corporate egress).
        # Pass the proxy explicitly rather than trust_env: httpx's env
        # parsing also chokes on some NO_PROXY values (e.g. "[::1]").
        proxy = None
        if os.environ.get("CHECK_USE_PROXY") == "1":
            proxy = (os.environ.get("CHECK_PROXY")
                     or os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
                     or os.environ.get("HTTP_PROXY") or os.environ.get("http_proxy"))
        # Respect a corporate CA bundle when the operator provides one;
        # httpx otherwise uses certifi and ignores SSL_CERT_FILE.
        verify = os.environ.get("SSL_CERT_FILE") or True
        async with httpx.AsyncClient(
                timeout=timeout, follow_redirects=False, trust_env=False,
                proxy=proxy, verify=verify, transport=transport) as client:
            current, current_method = url, method
            # httpx timeouts are per-operation; this caps the whole check
            # (redirects + body) at the monitor's timeout budget.
            async with asyncio.timeout(timeout):
                for _ in range(MAX_REDIRECTS + 1):
                    async with client.stream(current_method, current) as resp:
                        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("location"):
                            current = str(httpx.URL(current).join(resp.headers["location"]))
                            validate_url(current, allow_local=allow_local)  # re-guard each hop
                            if resp.status_code == 303 and current_method != "HEAD":
                                current_method = "GET"
                            continue
                        status = resp.status_code
                        retry_after = resp.headers.get("retry-after")
                        if current_method == "GET" and keyword:
                            chunks, size = [], 0
                            async for chunk in resp.aiter_bytes():
                                chunks.append(chunk)
                                size += len(chunk)
                                if size >= BODY_CAP:  # truly capped, never whole-body
                                    break
                            body = b"".join(chunks)[:BODY_CAP].decode("utf-8", "replace")
                        break
                else:
                    error = "too many redirects"
    except TimeoutError:
        error = "timeout"
    except BlockedUrl as exc:
        return {"at": int(time.time() * 1000), "state": "unknown", "latency_ms": None,
                "status": None, "error": f"blocked: {exc}"}
    except httpx.TimeoutException:
        error = "timeout"
    except (httpx.HTTPError, httpx.InvalidURL) as exc:
        # Include the reason (TLS verify, DNS, refused...) — "ConnectError"
        # alone sends users guessing. Scrub query strings: URLs may carry
        # tokens even though we tell users never to paste them.
        detail = re.sub(r"\?\S*", "?<redacted>", str(exc))[:160]
        error = f"network: {exc.__class__.__name__}" + (f" — {detail}" if detail else "")
        if os.environ.get("CHECK_USE_PROXY") != "1" and any(
                os.environ.get(k) for k in ("HTTPS_PROXY", "https_proxy")):
            error += " (proxy env present but CHECK_USE_PROXY not set)"

    latency_ms = int((time.monotonic() - started) * 1000)
    keyword_ok = (keyword in body) if (keyword and method == "GET") else True
    state, message = classify(status, expected, latency_ms, slow_ms, keyword_ok, error)
    if status in (405, 501) and method == "HEAD" and expected != status:
        state, message = "degraded", f"HTTP {status} for HEAD — try GET"
    if status == 429 and expected != 429 and retry_after:
        message += f" · retry after {retry_after}s"
    return {"at": int(time.time() * 1000), "state": state,
            "latency_ms": latency_ms if status is not None else None,
            "status": status, "error": message}
