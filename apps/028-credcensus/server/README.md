# CredCensus server

Python FastAPI companion mirroring the app's census/findings. Metadata only — secret values are refused (422) and never stored. Zero LLM calls.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /credentials`, `GET /credentials`, `GET /summary`.
Unknown last-used is reported as a count, never as "unused"; revoked credentials are excluded from findings. Tests: `pip install -r requirements-dev.txt && pytest`.
