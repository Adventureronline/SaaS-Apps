"""SSRF guards for outbound health checks.

Mirrors the app's validateUrl rules and goes further server-side: the
hostname is resolved and every resulting IP is checked, because a public
name can resolve to a private address (DNS rebinding / internal names).
Metadata and link-local addresses are blocked unconditionally; private /
loopback ranges need an explicit per-integration opt-in (allow_local).
Residual risk: validation resolves DNS, then httpx resolves again — a
rebinding attacker with a near-zero TTL could still swap answers between
the two lookups (no IP pinning; pinning would break TLS SNI/cert checks).
"""
from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urlparse

METADATA_HOSTS = {"metadata.google.internal", "metadata.google",
                  "instance-data", "instance-data-compute"}
METADATA_IPS = {"169.254.169.254", "100.100.100.200", "fd00:ec2::254"}


class BlockedUrl(ValueError):
    pass


PRIVATE_NETS = [ipaddress.ip_network(n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",  # RFC1918 LAN
    "127.0.0.0/8", "::1/128",                          # loopback
    "fc00::/7",                                        # IPv6 unique-local
)]
# Never fetchable, opt-in or not: "this host", reserved, broadcast.
RESERVED_NETS = [ipaddress.ip_network(n) for n in ("0.0.0.0/8", "240.0.0.0/4")]


def _unwrap(ip):
    """IPv4-mapped / 6to4 / Teredo IPv6 forms carry an IPv4 inside; check
    that address, or ::ffff:127.0.0.1 would sail past the IPv4 ranges."""
    if isinstance(ip, ipaddress.IPv6Address):
        for embedded in (ip.ipv4_mapped, ip.sixtofour,
                         ip.teredo[1] if ip.teredo else None):
            if embedded is not None:
                return embedded
    return ip


def _ip_blocked(ip: ipaddress._BaseAddress, allow_local: bool) -> str | None:
    ip = _unwrap(ip)
    if str(ip) in METADATA_IPS or ip.is_link_local:
        return "metadata/link-local blocked"
    if ip.is_multicast or ip.is_unspecified:
        return "reserved/multicast address blocked"
    if any(ip.version == net.version and ip in net for net in RESERVED_NETS):
        return "reserved address blocked"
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
    host = (parsed.hostname or "").lower().rstrip(".")  # localhost. == localhost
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

    # Non-canonical IP spellings (2130706433, 0x7f000001, 0177.0.0.1) are
    # parsed as loopback by inet_aton-style resolvers — reject outright.
    if re.fullmatch(r"[0-9]+|0x[0-9a-f]+", host) or (
            re.fullmatch(r"[0-9a-fx.]+", host) and "." in host
            and not re.fullmatch(r"\d+\.\d+\.\d+\.\d+", host)):
        raise BlockedUrl("non-canonical IP form blocked")
    if any(part.isdigit() and len(part) > 1 and part.startswith("0")
           for part in host.split(".")) and re.fullmatch(r"[\d.]+", host):
        raise BlockedUrl("non-canonical IP form blocked")
    if host == "localhost" or host.endswith((".localhost", ".local")):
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
