"""Passive public sources only: Cert Spotter CT, Cloudflare DoH, RDAP.

No port scanning, no probing of the target's hosts. The only requests go to
public log/DNS/registry services. httpx client is injectable for tests.
"""
from __future__ import annotations

import asyncio
import os

import httpx

from .rules import dangling_risk, extract_hosts, parse_dmarc, parse_spf

CERTSPOTTER = "https://api.certspotter.com/v1/issuances"
CRTSH = "https://crt.sh/"
DOH = "https://cloudflare-dns.com/dns-query"
RDAP = "https://rdap.org/domain/{domain}"
MAX_HOST_DNS = 60  # per-host A/CNAME lookups, labelled in the response


def make_client(transport=None) -> httpx.AsyncClient:
    """Async client; explicit proxy from env (some sandboxes break httpx's
    env parsing via bracketed NO_PROXY entries)."""
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    ca = os.environ.get("SSL_CERT_FILE")
    return httpx.AsyncClient(transport=transport, timeout=20,
                             proxy=proxy if transport is None else None,
                             verify=ca if ca and os.path.exists(ca) else True,
                             trust_env=False, follow_redirects=True,
                             headers={"user-agent": "SurfaceLedger/0.1"})


class SourceError(RuntimeError):
    pass


_SEMS: dict[int, asyncio.Semaphore] = {}


def _sem() -> asyncio.Semaphore:
    # Polite concurrency (proxies/CT APIs dislike bursts), one per event loop.
    loop = asyncio.get_running_loop()
    return _SEMS.setdefault(id(loop), asyncio.Semaphore(3))


async def _get(client: httpx.AsyncClient, url: str, **kw) -> httpx.Response:
    """GET with one retry on connection errors (flaky proxies/networks)."""
    async with _sem():
        try:
            return await client.get(url, **kw)
        except httpx.ConnectError:
            await asyncio.sleep(0.5)
            return await client.get(url, **kw)


async def fetch_ct(client: httpx.AsyncClient, domain: str) -> tuple[list[dict], str]:
    """Cert Spotter primary, crt.sh fallback. Returns (assets, source_note).

    Raises SourceError if both fail (e.g. Cert Spotter free quota 429) —
    an empty inventory must never be faked from a failed lookup.
    """
    errors = []
    try:
        r = await _get(client, CERTSPOTTER, params={
            "domain": domain, "include_subdomains": "true",
            "expand": ["dns_names", "issuer"]})
        r.raise_for_status()
        return extract_hosts(r.json(), domain), "certspotter"
    except (httpx.HTTPError, ValueError) as e:
        errors.append(f"certspotter: {e}")
    try:
        r = await _get(client, CRTSH, params={"q": f"%.{domain}", "output": "json"})
        r.raise_for_status()
    except (httpx.HTTPError, ValueError) as e:
        errors.append(f"crt.sh: {e}")
        raise SourceError("CT lookup failed (" + "; ".join(errors) + ")") from e
    issuances = [{
        "dns_names": (row.get("name_value") or "").split("\n"),
        "not_before": row.get("not_before"), "not_after": row.get("not_after"),
        "issuer": {"name": row.get("issuer_name")},
    } for row in r.json()]
    return extract_hosts(issuances, domain), "crt.sh fallback"


async def doh(client: httpx.AsyncClient, name: str, rtype: str) -> dict:
    r = await _get(client, DOH, params={"name": name, "type": rtype},
                         headers={"accept": "application/dns-json"})
    r.raise_for_status()
    data = r.json()
    return {"status": data.get("Status", -1),
            "answers": [{"name": a["name"], "type": a["type"], "ttl": a["TTL"],
                         "data": str(a["data"])} for a in data.get("Answer") or []]}


async def fetch_dns(client: httpx.AsyncClient, domain: str) -> dict:
    async def answers(name, rtype):
        try:
            return (await doh(client, name, rtype))["answers"]
        except httpx.HTTPError:
            return []

    a = await answers(domain, "A")
    aaaa = await answers(domain, "AAAA")
    mx = await answers(domain, "MX")
    txt = await answers(domain, "TXT")
    dmarc_txt = await answers(f"_dmarc.{domain}", "TXT")
    caa = await answers(domain, "CAA")
    ns = await answers(domain, "NS")
    return {
        "a": [x["data"] for x in a], "aaaa": [x["data"] for x in aaaa],
        "mx": [x["data"] for x in mx], "ns": [x["data"] for x in ns],
        "caa": [x["data"] for x in caa],
        "spf": parse_spf([x["data"] for x in txt]),
        "dmarc": parse_dmarc([x["data"] for x in dmarc_txt]),
    }


async def enrich_hosts(client: httpx.AsyncClient, assets: list[dict]) -> list[dict]:
    """Per-host A/CNAME via DoH (first MAX_HOST_DNS), dangling-CNAME grading."""
    async def one(asset: dict) -> dict:
        host = asset["host"].removeprefix("*.")
        asset = {**asset, "a": [], "cname": "", "dangling": None}
        try:
            a = await doh(client, host, "A")
            cname = await doh(client, host, "CNAME")
        except httpx.HTTPError:
            return asset
        asset["a"] = [x["data"] for x in a["answers"]]
        if cname["answers"]:
            asset["cname"] = cname["answers"][0]["data"]
            target = asset["cname"].rstrip(".")
            try:
                t_a = await doh(client, target, "A")
                t_aaaa = await doh(client, target, "AAAA")
                has_addr = bool(t_a["answers"] or t_aaaa["answers"])
                status = t_a["status"]
            except httpx.HTTPError:
                has_addr, status = False, None
            asset["dangling"] = dangling_risk(asset["cname"], status, has_addr)
        return asset

    head = [await one(a) for a in assets[:MAX_HOST_DNS]]
    tail = [{**a, "a": [], "cname": "", "dangling": None,
             "dns_skipped": f"beyond first {MAX_HOST_DNS} hosts"}
            for a in assets[MAX_HOST_DNS:]]
    return list(head) + tail


async def fetch_rdap(client: httpx.AsyncClient, domain: str) -> dict:
    """Domain expiry + registrar. Unknown on failure — never faked."""
    try:
        r = await _get(client, RDAP.format(domain=domain),
                             headers={"accept": "application/rdap+json"})
        r.raise_for_status()
        data = r.json()
    except (httpx.HTTPError, ValueError):
        return {"expiry": None, "registrar": None, "note": "RDAP unavailable; expiry unknown."}
    expiry = next((e.get("eventDate") for e in data.get("events") or []
                   if e.get("eventAction") == "expiration"), None)
    registrar = None
    for ent in data.get("entities") or []:
        if "registrar" in (ent.get("roles") or []):
            for field in (ent.get("vcardArray") or [None, []])[1]:
                if field and field[0] == "fn":
                    registrar = field[3]
    return {"expiry": expiry, "registrar": registrar}
