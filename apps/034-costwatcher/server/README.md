# CostWatcher API (companion)

FastAPI mirror of the anomaly / projection / budget engine. Zero AI calls.
Payloads carrying key/secret fields are rejected (422) — no key handling at all.

```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000
# or: docker compose up --build   (API + PostgreSQL)
pytest -q                        # needs requirements-dev.txt
```

- `GET /health` → `{app, version, llm_calls: 0}`
- `POST /analyze` `{entries, budgets, today}` → totals by currency, projections,
  anomalies, budget statuses. Sample entries excluded; no data = unknown projection.
