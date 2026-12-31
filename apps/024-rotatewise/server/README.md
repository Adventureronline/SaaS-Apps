# RotateWise server

Python FastAPI companion mirroring the app core: metadata-only secret
inventory, policy engine (prod 90d / staging 180d / dev 365d, API-token and
password caps, per-secret overrides), expiring exceptions, overdue findings,
rotation calendar, audit log.

Secret values are refused with HTTP 422 — including AWS/GitHub/sk-/Slack/
Google key shapes, JWTs, private-key blocks, labelled `password=…` values,
and URLs with embedded passwords. There is no column that can hold a value.

```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000   # SQLite fallback
docker compose up                  # API + PostgreSQL (schema.sql)
pytest                             # needs requirements-dev.txt
```

Endpoints: `GET /health /policies /secrets /findings?today= /calendar /audit`,
`POST /secrets`, `POST /secrets/{id}/rotate`.
