# SurfaceLedger scanner service (Python + FastAPI + PostgreSQL)

Server companion to the SurfaceLedger app: the same passive external
attack-surface scan, as an API with snapshot history in a real database.
**Passive only** — Cert Spotter CT logs (crt.sh fallback), Cloudflare
DNS-over-HTTPS, and RDAP. No port scanning, no probing of target hosts.

## Stack

Python 3.12 · FastAPI · httpx · PostgreSQL 16 (SQLite fallback for local
tests) · Docker Compose. Severity rules in `app/rules.py` are ported 1:1
from the app's `src/lib.ts` (high = dangling CNAME NXDOMAIN / cert ≤7d /
domain ≤30d; medium = cert ≤30d / missing SPF·DMARC / disappeared; low =
DMARC p=none / missing CAA; info = new subdomain / missing-once / wildcard;
risk = high×25 + medium×10 + low×3 + info×1, capped 100).

## Run

```bash
docker compose up --build          # API on :8000, Postgres alongside
curl localhost:8000/health
curl -X POST localhost:8000/scans -H 'content-type: application/json' \
  -d '{"domain":"example.com","attested":true}'
```

`attested:true` is required — you confirm you own the domain or are
authorized to monitor it. Without it the API returns 403 and scans nothing.

Without Docker (SQLite fallback):

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/uvicorn app.main:app --port 8000
```

## API

| Route | What |
|---|---|
| `POST /scans` | Run a passive scan, store snapshot, return assets + findings + diff |
| `GET /scans?domain=` | Scan history |
| `GET /scans/{id}` | One scan with assets + findings |
| `GET /domains/{domain}/snapshots` | Snapshot history with host lists |
| `GET /domains/{domain}/diff` | Added/removed/kept between last two snapshots |
| `GET /health` | Liveness + which database is in use |

Diff uses the app's 2-miss grace: a host absent once is `missing-once`
(info), absent twice is `gone` (medium). If CT lookup fails on both sources
(e.g. Cert Spotter free-quota 429) the API returns 502 — it never fakes an
empty inventory.

## Database

`schema.sql` is the PostgreSQL schema (`scans`, `scan_assets`, `findings`,
`asset_state`), applied automatically on startup when `DATABASE_URL` is a
`postgresql://` URL. Otherwise SQLite (`DATABASE_PATH`) with the same tables.

## Tests + live proof

```bash
.venv/bin/python -m pytest -q        # 6 passed, mocked network fixtures
.venv/bin/python scripts/live_proof.py   # real CT + DoH + RDAP, no probing
```

Live proof 2026-12-26 (`../docs/live-server-proof.txt`): example.com 3 hosts,
SPF `-all`, DMARC `p=reject`, expiry 2027-08-13; github.com 58 hosts,
DMARC `p=quarantine`, CAA present, expiry 2028-10-09 — matching the app's
own live proof.

## Honest limits

CT logs are historical (dead hosts appear, cert-less hosts are invisible);
dangling-CNAME is a heuristic with confidence labels, NXDOMAIN is not proof
of claimability; cert expiry is the latest *issued* cert, not necessarily
the one served; per-host DNS covers the first 60 hosts, labelled in the
response; RDAP failure shows expiry unknown, never faked.
