# RenewalDeck API (companion)

FastAPI mirror of the decision-deadline / state / uplift / exposure engine.
Zero AI calls. Secret-named fields and secret-shaped values are rejected (422).

```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000
# or: docker compose up --build   (API + PostgreSQL)
pytest -q                        # needs requirements-dev.txt
```

- `GET /health` → `{app, version, llm_calls: 0}`
- `POST /analyze` `{contracts, today}` → per-contract deadline/state/uplift,
  exposure by currency, unknown counts. Sample contracts excluded;
  terminated/notice-given never alert; unknown notice = unknown state.
