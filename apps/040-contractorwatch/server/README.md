# ContractorWatch API (companion)

FastAPI mirror of the contractor access expiry findings engine
(`POST /analyze`, `GET /health`). Zero AI calls. Secret-named fields and
secret-shaped values are rejected (422) — no key handling at all. Sample
grants are excluded from counts; the analysis log stores counts only.
PostgreSQL when `DATABASE_URL` is set, SQLite fallback;
`docker compose up` for local dev.
