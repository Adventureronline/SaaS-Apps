# FreshPipe server

Python FastAPI companion mirroring the app's freshness rules. Zero LLM calls, no keys.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /runs` (dedupe/upsert), `POST /import` (dbt `run_results` / Airflow `dag_runs` / GitHub `workflow_runs` / FreshPipe backup restore), `GET /backup`, `GET /summary?now=<ISO>`, `PATCH /pipelines/{pipeline}` (edit owner/SLA/interval), `DELETE /pipelines/{pipeline}`, `DELETE /runs/{id}`, `DELETE /runs`.
GitHub repo input validation + workflow-run mapping mirror the client (strict `owner/repo`, no SLA guessed → UNKNOWN).
Missing/unparseable timestamp → UNKNOWN, future timestamp → clock-skew flag, epoch timestamps parsed, run-in-progress → RUNNING, never guessed fresh. Version 0.2.0.
Tests: `pip install -r requirements-dev.txt && pytest`.
