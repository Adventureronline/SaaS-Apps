# RotateWise server

Python FastAPI companion (v0.2.0) mirroring the app core: metadata-only
secret inventory, policy engine (prod 90d / staging 180d / dev 365d,
API-token and password caps, per-secret overrides), expiring exceptions,
overdue findings, rotation calendar, audit log, provenance
(`source` / `imported_at` / `rotation_enabled`).

Honesty rules mirror the app: unknown environment = no policy,
flagged needs-classification, never the lax dev default and never ok;
future/impossible dates read invalid/unknown; exception expiry is a
local calendar date, honored through that day.

Secret values are refused with HTTP 422 on direct writes — including
AWS/GitHub/GitLab/sk-/Stripe/Slack/Google/npm/PyPI/HF key shapes, JWTs,
bearer tokens, private-key blocks, labelled `password=…` values, and URLs
with embedded passwords (ARNs are metadata, not values). On import,
value-shaped fields (`SecretString`, `value`, `password`, …) are stripped
and counted, never stored. There is no column that can hold a value.

```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000   # SQLite fallback
docker compose up                  # API + PostgreSQL (schema.sql)
pytest                             # needs requirements-dev.txt
```

Endpoints: `GET /health /policies /secrets /findings?today= /calendar
/audit /backup`, `POST /secrets` (upsert — re-posting the same
name+system+environment updates in place), `PUT /secrets/{id}` (edit in
place), `POST /secrets/{id}/rotate`, `POST /import` with `{"text": …}`
(generic CSV/JSON, AWS IAM credential report CSV, AWS Secrets Manager
list-secrets JSON, Azure Key Vault secret list JSON, or a RotateWise
backup — deduped, value fields stripped + counted).
