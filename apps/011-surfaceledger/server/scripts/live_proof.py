"""Live passive-source proof for the SurfaceLedger scanner service.

Runs one real scan (example.com + github.com) through the same code path as
POST /scans, against Cert Spotter CT + Cloudflare DoH + RDAP. No probing.
Usage: .venv/bin/python scripts/live_proof.py [domain ...]
"""
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.rules import build_findings, risk_score
from app.sources import (SourceError, enrich_hosts, fetch_ct, fetch_dns,
                         fetch_rdap, make_client)


async def proof(domain: str) -> None:
    async with make_client() as client:
        dns = await fetch_dns(client, domain)
        rdap = await fetch_rdap(client, domain)
    try:
        async with make_client() as client:
            assets, source = await fetch_ct(client, domain)
            assets = await enrich_hosts(client, assets)
    except SourceError as e:
        assets, source = [], f"CT unavailable ({e})"
    findings = build_findings(domain, dns, rdap, assets, {})
    print(f"{domain}: CT via {source}, {len(assets)} hosts, "
          f"sample {[a['host'] for a in assets[:5]]}")
    print(f"  SPF {dns['spf']['record'] or 'missing'} | "
          f"DMARC {dns['dmarc']['record'] or 'missing'} | CAA {len(dns['caa'])}")
    print(f"  RDAP expiry {rdap['expiry']} registrar {rdap['registrar']}")
    print(f"  risk {risk_score(findings)}")


if __name__ == "__main__":
    for domain in sys.argv[1:] or ["example.com", "github.com"]:
        asyncio.run(proof(domain))
