# CredCensus server

Python FastAPI companion mirroring the app's census/findings (v0.2.0). Metadata only — secret values are refused (422) and never stored: secret-named fields (`password`, `api_key`, `access_token`, `secret`, `private_key`, …) and secret-shaped values (`sk_live_…`, `sk-…`, `ghp_…`, `AKIA…`, hex ≥32 chars, long segmented tokens) in any field. Impossible dates rejected. Zero LLM calls.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /credentials` (dedupe/upsert on name+system+env), `PUT /credentials/{id}` (edit in place), `DELETE /credentials/{id}`, `DELETE /credentials` (clear all), `POST /credentials/import` (`{credentials:[…]}`, GCP `{keys:[…]}`, or `{csv:"…"}` inventory / AWS IAM credential report — refused rows counted, never stored), `GET /credentials`, `GET /export` (restorable JSON backup, sample labelled), `GET /summary`.

Coverage score is scaled by census size (`100 − Σ(weight × affected ÷ active)`); unknown last-used is reported as a count, never as "unused"; revoked credentials are excluded from findings; sample rows are labelled, purged by the first real import, and never mix with real data. Tests: `pip install -r requirements-dev.txt && pytest`.
