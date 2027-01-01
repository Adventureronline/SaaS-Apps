# OutputAutopsy API

FastAPI companion mirroring the app's summary / repeat / aging / MTTR logic.
Zero LLM calls; **no API-key handling server-side** — payloads containing key
fields are rejected (422), never stored. The optional AI draft is
bring-your-own-key in the client only.

```bash
pip install -r requirements-dev.txt
uvicorn app.main:app --reload   # SQLite fallback: outputautopsy.db
pytest
docker compose up               # API + PostgreSQL
```

Endpoints: `GET /health` (llm_calls: 0), `POST /incidents`, `GET /incidents`,
`GET /summary?now=YYYY-MM-DD` (injectable “today” for aging/trend).
Set `DATABASE_URL` for PostgreSQL; otherwise SQLite. Schema: `schema.sql`.
