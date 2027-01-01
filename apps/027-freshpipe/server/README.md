# FreshPipe server

Python FastAPI companion mirroring the app's freshness rules. Zero LLM calls, no keys.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /runs`, `GET /summary?now=<ISO>`, `DELETE /runs`.
Missing/unparseable timestamp → UNKNOWN, future timestamp → clock-skew flag, never guessed fresh.
Tests: `pip install -r requirements-dev.txt && pytest`.
