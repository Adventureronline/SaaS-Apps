# VendorGate server

Python FastAPI companion mirroring the app's verdict engine. Zero LLM calls, no keys, secret-free.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback (vendorgate.db)
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /evaluate` (verdict only), `POST /assessments` (store + verdict),
`GET /assessments`, `GET /summary`. Unknown training/retention/DPA/evidence never passes.
Tests: `pip install -r requirements-dev.txt && pytest`.
