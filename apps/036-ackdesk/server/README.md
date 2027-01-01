# AckDesk API (companion)

FastAPI mirror of the acknowledgement-coverage engine. Zero AI calls.
Payloads carrying key/secret fields or secret-shaped values are rejected (422).

```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000
# or: docker compose up --build   (API + PostgreSQL)
pytest -q                        # needs requirements-dev.txt
```

- `GET /health` → `{app, version, llm_calls: 0}`
- `POST /coverage` `{policies, people, acks, today}` → per current policy version:
  eligible/compliant/stale/never/unknown-date/future-date, leavers excluded,
  unknown-status flagged, `pct: null` when nobody is eligible (never 0).
  Sample rows excluded.
