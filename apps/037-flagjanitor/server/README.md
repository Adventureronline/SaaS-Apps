# FlagJanitor API (companion)

FastAPI mirror of the stale-flag scoring engine (`POST /analyze`, `GET /health`).
Zero AI calls. Secret-named fields and secret-shaped values are rejected (422) —
no key handling at all. Sample flags are excluded from counts; the analysis log
stores counts only. PostgreSQL when `DATABASE_URL` is set, SQLite fallback;
`docker compose up` for local dev.
