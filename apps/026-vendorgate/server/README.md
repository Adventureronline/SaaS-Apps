# VendorGate server

Python FastAPI companion mirroring the app's verdict engine. Zero LLM calls, no keys, secret-free.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback (vendorgate.db)
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /evaluate` (verdict only), `POST /assessments` (store + verdict),
`GET /assessments`, `GET /summary`. Unknown training/retention/DPA/evidence never passes; an invalid evidence date is unknown, never current; unrecognised data classes are flagged unknown. Assessments carry an optional sign-off snapshot (`assessed_by`/`signoff_date`/`signoff_verdict`); `/evaluate` returns it plus a `drift` warning when the live verdict differs. Re-posting the same `id` upserts.
Tests: `pip install -r requirements-dev.txt && pytest`.
