# ExpiryVault server

FastAPI companion mirroring client assess/forecast (`POST /analyze`, `GET /health`).
PostgreSQL via `DATABASE_URL`, SQLite fallback. Counts-only analysis log.
Full document/card numbers rejected (422); last4 only.

```bash
docker compose up --build
# or: pip install -r requirements-dev.txt && pytest && uvicorn app.main:app
```
