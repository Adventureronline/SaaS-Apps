# ProbeDeck server

Python FastAPI companion mirroring the app's deterministic scoring and
pre-run estimate. Zero LLM calls, and **no key handling server-side**:
requests carrying `api_key`/`authorization`/etc. fields are rejected (422).
Live bring-your-own-key runs happen only in the downloaded app, directly
against the user's own endpoint.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback (probedeck.db)
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health` (version 0.2.0), `POST /score` (cases + responses
+ optional live `errors` → scorecard, optional `store:true`),
`POST /estimate` (estimate + hard-cap plan), `GET /runs`. NOT RUN never
passes; empty/whitespace responses fail every card; unknown
category/severity/assertion type is rejected 422 (never defaulted);
invalid regex is an ERROR; live errors count as run-and-failed in the
weighted score; assertion details are secret-redacted.
Tests: `pip install -r requirements-dev.txt && pytest`.
