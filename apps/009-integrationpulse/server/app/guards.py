"""SSRF guards for outbound health checks.

Mirrors the app's validateUrl rules and goes further server-side: the
hostname is resolved and every resulting IP is checked, because a public
name can resolve to a private address (DNS rebinding / internal names).
Metadata and link-local addresses are blocked unconditionally; private /
loopback ranges need an explicit per-integration opt-in (allow_local).
"""
from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse

METADATA_HOSTS = {"metadata.google.internal", "metadata.google"}
METADATA_IPS = {"169.254.169.254", "100.100.100.200", "fd00:ec2::254"}


class BlockedUrl(ValueError):
    pass


PRIVATE_NETS = [ipaddress.ip_network(n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",  # RFC1918 LAN
    "127.0.0.0/8", "::1/128",                          # loopback
    "fc00::/7",                                        # IPv6 unique-local
)]


def _ip_blocked(ip: ipaddress._BaseAddress, allow_local: bool) -> str | None:
    if str(ip) in METADATA_IPS or ip.is_link_local:
        return "metadata/link-local blocked"
    if ip.is_multicast or ip.is_unspecified:
        return "reserved/multicast address blocked"
    # Not ip.is_private: that also flags CGNAT/benchmarking ranges some
    # resolvers legitimately return for public hosts.
    if any(ip in net for net in PRIVATE_NETS) and not allow_local:
        return "localhost/LAN needs per-monitor opt-in (allow_local)"
    return None


def validate_url(url: str, allow_local: bool = False, resolve: bool = True) -> str:
    """Return the URL if safe to fetch, else raise BlockedUrl."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise BlockedUrl("only http/https")
    if parsed.username or parsed.password:
        raise BlockedUrl("credentials in URL not allowed — no secrets")
    host = (parsed.hostname or "").lower()
    if not host:
        raise BlockedUrl("missing hostname")
    if host in METADATA_HOSTS:
        raise BlockedUrl("metadata/link-local blocked")

    # Literal IP: check directly, no DNS needed.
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
            raise BlockedUrl("localhost/LAN needs per-monitor opt-in (allow_local)")
        return url

    if resolve:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80),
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
