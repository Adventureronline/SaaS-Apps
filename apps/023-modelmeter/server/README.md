# ModelMeter server (v0.2.0)

Python FastAPI companion mirroring the app's cost maths: date-aware pricing
(Gemini 3.8 Flash promo through 2026-12-31, doubled from 2027-01-01, by row
date), subset vs additional (Anthropic-shaped) cached tokens, dedupe by stable
row identity, sample purge on first real row, known-only recent-pace
projection that refuses stale data, OpenRouter price-payload apply, and
backup export/restore including prices, budget and settings.
Zero LLM calls, no provider keys; the server makes no network calls itself —
the client fetches `https://openrouter.ai/api/v1/models` (no key) and posts
the payload to `POST /prices/openrouter`.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `GET /prices`, `POST /prices/openrouter`,
`POST /usage` (dedupes), `POST /import` (bulk, reports duplicates skipped),
`PUT /usage/{id}`, `DELETE /usage/{id}`, `GET /summary?today=YYYY-MM-DD`,
`POST /estimate`, `GET /backup`, `POST /backup/restore`.
Unknown model → cost `null` / estimate 404, never guessed.
Tests: `pip install -r requirements-dev.txt && pytest`.
