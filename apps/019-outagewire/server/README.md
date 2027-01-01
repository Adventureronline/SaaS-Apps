# OutageWire server · v0.3.0

Python FastAPI companion mirroring the app core: dependency register with
edit-in-place (`PATCH`), live Statuspage checks fetching
`/api/v2/summary.json` (overall + component status) and
`/api/v2/incidents.json` (real incident history, merged deduped by vendor
external id, provenance `source_url` + `checked_at`), component-mapped
effective status, feature impact map, `/metrics` (time-weighted uptime,
valid-only MTTR, flagged future/invalid incidents), incident edit/resolve,
and `/backup` + `/backup/import` round-trip with re-import dedupe.

Custom feeds must be public https: localhost, private/reserved IPs,
metadata hosts and `javascript:` are refused (basic SSRF guard), and the
server does not follow redirects. A failed fetch records indicator
`unknown` — never operational, never an outage. The server never stores
sample data (`contains_sample: false` in backups).

```bash
docker compose up --build   # api + postgres, http://localhost:8000/docs
# or local SQLite:
pip install -r requirements.txt
uvicorn app.main:app --reload
```

`DATABASE_URL` set → PostgreSQL (`schema.sql`); unset → SQLite fallback.
v0.3.0 columns migrate in place on startup (`app/db.py`).
