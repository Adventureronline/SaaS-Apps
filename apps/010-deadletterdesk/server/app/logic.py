"""DeadLetterDesk domain logic — mirrors src/lib.ts in the desktop/mobile app.

Classification stamps, duplicate-risk rating, Stripe/GitHub HMAC signature
verification, and SSRF guards for replay targets. Secrets are used in-memory
per verification request only; nothing here stores or logs them.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import re
import socket
import time
from urllib.parse import urlparse

METADATA_HOSTS = {"metadata.google.internal", "metadata.google"}
METADATA_IPS = {"169.254.169.254", "100.100.100.200", "fd00:ec2::254"}
SENSITIVE_HEADERS = {"authorization", "cookie", "x-api-key", "api-key", "x-auth-token"}


class BlockedUrl(ValueError):
    pass


def classify(last_status: int | None, last_error: str = "") -> dict:
    """retryable vs permanent vs unknown — timeout is never 'failed'."""
    e = (last_error or "").lower()
    if last_status in (408, 425):
        return {"kind": "retryable",
                "why": f"{last_status} {'request timeout' if last_status == 408 else 'too early'} — receiver asked for a later retry, it did not refuse the payload."}
    if last_status == 429:
        return {"kind": "retryable",
                "why": "429 rate-limited — receiver answered and asked you to slow down. Safe to retry after a pause."}
    if last_status is not None and last_status >= 500:
        return {"kind": "retryable",
                "why": f"{last_status} server error — receiver answered and refused. Replay may succeed once it recovers."}
    if last_status is not None and last_status >= 400:
        return {"kind": "permanent",
                "why": f"{last_status} client error — replaying unchanged will almost certainly fail identically. Fix payload/auth/URL first."}
    if last_status is not None and 300 <= last_status < 400:
        return {"kind": "permanent",
                "why": f"{last_status} redirect — the payload was not accepted at this URL and redirects are not followed. Fix the target URL first."}
    if last_status is not None and 200 <= last_status < 300:
        return {"kind": "permanent", "why": f"{last_status} success — this already landed. Do not replay."}
    if re.search(r"timeout|timed out|etimedout|abort", e):
        return {"kind": "unknown",
                "why": "Timeout — receiver may have processed it and answered too slowly. Never relabel this 'failed'."}
    if re.search(r"network|dns|fetch|connection|econn|socket|name_not_resolved|unreachable", e):
        return {"kind": "retryable",
                "why": "Network error before an answer — likely never arrived, but not proven."}
    return {"kind": "unknown",
            "why": "No status and no clear error — outcome unknown. Treat as possibly delivered."}


DEDUPE_HEADER = re.compile(
    r"idempotency|x-github-delivery|x-shopify-webhook-id|svix-id|webhook-id|x-request-id", re.I)


def find_idempotency_key(headers: dict, payload: str) -> str | None:
    for k, v in (headers or {}).items():
        if DEDUPE_HEADER.search(k) and v:
            return str(v)
    try:
        obj = json.loads(payload)
    except (ValueError, TypeError):
        return None
    if isinstance(obj, dict):
        for k in ("idempotency_key", "idempotencyKey", "event_id", "delivery_id", "id"):
            v = obj.get(k)
            if (isinstance(v, str) and v) or isinstance(v, (int, float)):
                return str(v)
    return None


def duplicate_risk(state: str, last_status: int | None, last_error: str,
                   headers: dict, payload: str) -> dict:
    key = find_idempotency_key(headers, payload)
    kind = classify(last_status, last_error)["kind"]
    if state == "delivered" or (last_status is not None and 200 <= last_status < 300):
        return {"level": "high", "idempotency_key": key,
                "why": "Already delivered — replay is a duplicate by definition."}
    if kind == "unknown":
        if key:
            return {"level": "elevated", "idempotency_key": key,
                    "why": f"Outcome unknown, but a dedupe id ({key}) is present — a correct receiver dedupes on it."}
        return {"level": "high", "idempotency_key": None,
                "why": "Outcome unknown and no idempotency/delivery id found — receiver may already have processed this. Replay can double-charge/double-ship."}
    if kind == "permanent":
        return {"level": "low", "idempotency_key": key,
                "why": "Receiver refused it; duplicate risk low, but replay unchanged will fail again."}
    return {"level": "low", "idempotency_key": key,
            "why": "Receiver answered and refused (or never got it) — replay duplicate risk is low."}


def payload_sha256(payload: str) -> str:
    return hashlib.sha256(payload.encode()).hexdigest()


def redact_headers(headers: dict) -> dict:
    """Never persist credential headers; signature headers are not secrets."""
    return {k: ("[redacted]" if k.lower() in SENSITIVE_HEADERS else str(v))
            for k, v in (headers or {}).items()}


def _hmac_hex(secret: str, msg: str) -> str:
    return hmac.new(secret.encode(), msg.encode(), hashlib.sha256).hexdigest()


def verify_github(payload: str, signature_header: str, secret: str) -> dict:
    expected = "sha256=" + _hmac_hex(secret, payload)
    ok = bool(secret) and hmac.compare_digest(
        expected, (signature_header or "").strip().lower())
    return {"ok": ok, "provider": "github",
            "why": "Signature valid." if ok else "Signature does not match payload + secret."}


def verify_stripe(payload: str, signature_header: str, secret: str,
                  now_sec: int | None = None, tolerance_sec: int = 300) -> dict:
    t, v1s = 0, []
    for piece in (signature_header or "").split(","):
        if "=" in piece:
            k, v = piece.strip().split("=", 1)
            if k == "t" and not t:
                try:
                    t = int(v)
                except ValueError:
                    t = 0
            elif k == "v1" and v:
                v1s.append(v)
    if not t or not v1s:
        return {"ok": False, "provider": "stripe", "why": "Header missing t= or v1=."}
    now = int(time.time()) if now_sec is None else now_sec
    if abs(now - t) > tolerance_sec:
        return {"ok": False, "provider": "stripe",
                "why": f"Timestamp outside {tolerance_sec}s window — possible replay attack or clock skew."}
    expected = _hmac_hex(secret, f"{t}.{payload}")
    # Several v1 values appear during secret rotation — any match is valid.
    ok = any(hmac.compare_digest(expected, v.lower()) for v in v1s)
    return {"ok": ok, "provider": "stripe",
            "why": "Signature valid and timestamp fresh." if ok
                   else "Signature does not match payload + secret."}


def _ip_blocked(ip, allow_local: bool) -> str | None:
    embedded = getattr(ip, "ipv4_mapped", None) or getattr(ip, "sixtofour", None)
    if embedded is not None:
        return _ip_blocked(embedded, allow_local)
    if str(ip) in METADATA_IPS or ip.is_link_local:
        return "metadata/link-local blocked"
    if ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return "reserved/multicast address blocked"
    if (ip.is_private or ip.is_loopback) and not allow_local:
        return "localhost/LAN needs explicit opt-in (allow_local)"
    return None


def validate_url(url: str, allow_local: bool = False, resolve: bool = True) -> str:
    """SSRF guard for replay targets. Resolves hostnames and checks every IP,
    so a public name pointing at a private address is still blocked."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise BlockedUrl("only http/https targets")
    if parsed.username or parsed.password:
        raise BlockedUrl("credentials in URL are refused")
    host = (parsed.hostname or "").lower()
    if not host:
        raise BlockedUrl("missing hostname")
    if host in METADATA_HOSTS:
        raise BlockedUrl("metadata/link-local blocked")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None:
        reason = _ip_blocked(ip, allow_local)
        if reason:
            raise BlockedUrl(reason)
        return url
    if host == "localhost" or host.endswith(".local"):
        if not allow_local:
            raise BlockedUrl("localhost/LAN needs explicit opt-in (allow_local)")
        return url
    if resolve:
        try:
            infos = socket.getaddrinfo(
                host, parsed.port or (443 if parsed.scheme == "https" else 80),
                proto=socket.IPPROTO_TCP)
        except socket.gaierror as exc:
            raise BlockedUrl(f"DNS resolution failed: {exc}") from exc
        if not infos:
            raise BlockedUrl("DNS resolution returned no addresses")
        for info in infos:
            addr = info[4][0]
            reason = _ip_blocked(ipaddress.ip_address(addr), allow_local)
            if reason:
                raise BlockedUrl(f"{host} resolves to {addr}: {reason}")
    return url
