# RunbookRehearsal server

Python FastAPI companion mirroring the app's deterministic gap/drill scoring, **v0.1.0**.
Rehearsal only; counts only are logged, runbook contents/secrets never stored.
Payloads with key fields are rejected (422).

## Run
```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000        # SQLite fallback (runbookrehearsal.db)
docker compose up                        # API + PostgreSQL (schema.sql)
```

## Endpoints
- `GET /health` — status, `llm_calls: 0`
- `POST /analyze` — runbook JSON → gaps/readiness + dependency report
- `POST /drill-score` — `{runbook, results}` → counts, pass rate, RTO verdict (unknown never met)

## Test
```bash
pip install -r requirements-dev.txt && pytest
```
