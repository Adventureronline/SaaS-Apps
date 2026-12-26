"""SurfaceLedger passive scanner service (FastAPI).

POST /scans runs one passive scan of an attested domain: Cert Spotter CT
(crt.sh fallback) + Cloudflare DoH + RDAP, graded by the same transparent
severity rules as the app, stored as a snapshot, diffed against the
previous snapshot with the 2-miss grace. No port scanning, no probing.
"""
from __future__ import annotations

import os

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from .db import Store
from .rules import (build_findings, diff_hosts, is_valid_domain,
                    normalize_domain, risk_score)
from .sources import (MAX_HOST_DNS, SourceError, enrich_hosts, fetch_ct,
                      fetch_dns,
                      fetch_rdap, make_client)

app = FastAPI(title="SurfaceLedger scanner", version="0.1.0")
store = Store()
# Injectable for tests (httpx.MockTransport); None = real network.
transport: httpx.AsyncBaseTransport | None = None


class ScanRequest(BaseModel):
    domain: str
    attested: bool = False  # "I own this domain or am authorized to monitor it"


@app.get("/health")
def health():
    return {"ok": True, "service": "surfaceledger-scanner",
            "database": "postgres" if store.is_pg else "sqlite"}


@app.post("/scans", status_code=201)
async def create_scan(req: ScanRequest):
    domain = normalize_domain(req.domain)
    if not is_valid_domain(domain):
        raise HTTPException(422, f"Not a valid root domain: {req.domain!r}")
    if not req.attested:
        raise HTTPException(
            403, "Attestation required: confirm you own this domain or are "
                 "authorized to monitor it. Passive public-source checks only.")

    try:
        async with make_client(transport) as client:
            assets, ct_source = await fetch_ct(client, domain)
    except SourceError as e:
        raise HTTPException(502, str(e)) from e
    async with make_client(transport) as client:
        dns = await fetch_dns(client, domain)
        rdap = await fetch_rdap(client, domain)
        assets = await enrich_hosts(client, assets)

    hosts = [a["host"] for a in assets]
    diff = diff_hosts(store.previous_hosts(domain), hosts)
    grace = store.update_asset_state(
        domain, hosts, {a["host"]: a for a in assets})
    diff = {**diff, **grace}
    findings = build_findings(domain, dns, rdap, assets, diff)
    risk = risk_score(findings)
    source_note = (f"CT: {ct_source}; DNS: Cloudflare DoH; RDAP: rdap.org; "
                   f"per-host DNS first {MAX_HOST_DNS} hosts")
    scan_id = store.save_scan(domain, req.attested, risk, dns, rdap,
                              source_note, assets, findings)
    return {"scan_id": scan_id, "domain": domain, "risk": risk,
            "diff": diff, "assets": assets, "findings": findings,
            "dns": dns, "rdap": rdap, "source_note": source_note,
            "limits": "Passive only. CT is historical; dangling-CNAME is a "
                      "heuristic with confidence labels; cert expiry is the "
                      "latest issued cert, not necessarily the one served."}


@app.get("/scans")
def list_scans(domain: str | None = None):
    return store.list_scans(normalize_domain(domain) if domain else None)


@app.get("/scans/{scan_id}")
def get_scan(scan_id: int):
    scan = store.get_scan(scan_id)
    if not scan:
        raise HTTPException(404, "Scan not found")
    return scan


@app.get("/domains/{domain}/snapshots")
def snapshots(domain: str):
    return store.snapshots(normalize_domain(domain))


@app.get("/domains/{domain}/diff")
def latest_diff(domain: str):
    """Diff of the two most recent snapshots (added/removed/kept)."""
    snaps = store.snapshots(normalize_domain(domain))
    if len(snaps) < 2:
        return {"domain": normalize_domain(domain), "snapshots": len(snaps),
                "added": snaps[0]["hosts"] if snaps else [],
                "removed": [], "kept": [],
                "note": "Need two scans for a real diff; first scan is all-new."}
    return {"domain": normalize_domain(domain), "snapshots": len(snaps),
            **diff_hosts(snaps[-2]["hosts"], snaps[-1]["hosts"])}
