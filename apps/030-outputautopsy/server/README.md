# OutputAutopsy API

FastAPI companion (v0.2.0) mirroring the app's summary / repeat / aging / MTTR logic,
lifecycle transitions (open → investigating → fixed → closed + reopen, resolved-date
stamp/clear), edit/delete, upsert dedupe by id, strict calendar dates, and the
JSON backup export/import round-trip (legacy v0.1 `exportedIncidents` accepted).
Zero LLM calls; **no API-key handling server-side** — payloads containing key
fields are rejected (422), never stored. The optional AI draft is
bring-your-own-key in the client only.

```bash
pip install -r requirements-dev.txt
uvicorn app.main:app --reload   # SQLite fallback: outputautopsy.db
pytest
docker compose up               # API + PostgreSQL
```

Endpoints: `GET /health` (llm_calls: 0, version), `POST /incidents` (upsert by id),
`POST /incidents/import` (backup restore, added/updated/skipped report),
`PATCH /incidents/{id}`, `POST /incidents/{id}/transition`, `DELETE /incidents/{id}`,
`GET /incidents`, `GET /export` (JSON backup, SAMPLE-labelled, key-like strings stripped),
`GET /summary?now=YYYY-MM-DD` (injectable “today” for aging/trend).
Set `DATABASE_URL` for PostgreSQL; otherwise SQLite. Schema: `schema.sql`.
