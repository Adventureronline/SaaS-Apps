# ScopeWhatIf server

Python FastAPI companion mirroring the app's deterministic simulator. Simulates, never executes.
Zero LLM calls, no API-key handling server-side (payloads with key fields are rejected).

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback (scopewhatif.db)
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /simulate` ({permissions, steps} → per-step
ALLOW / NEEDS APPROVAL / DENY with trace reasons, counts, spend). Only decision
counts are logged — never scenario contents, never keys.
Tests: `pip install -r requirements-dev.txt && pytest`.
