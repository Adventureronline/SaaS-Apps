# ReadinessDeck API (companion)

FastAPI mirror of the go/no-go verdict engine (`POST /analyze`, `GET /health`).
Zero AI calls. Secret-shaped values and non-http(s) evidence links are
rejected (422) — no key handling at all. Sample releases are excluded from
counts; the analysis log stores counts only. PostgreSQL when `DATABASE_URL`
is set, SQLite fallback; `docker compose up` for local dev.
