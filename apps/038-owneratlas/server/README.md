# OwnerAtlas API (companion)

FastAPI mirror of the ownership-coverage scoring engine (`POST /analyze`,
`GET /health`). Zero AI calls. Secret-named fields, secret-shaped values and
unsafe links are rejected (422) — no key handling at all. Sample services are
excluded from counts; the analysis log stores counts only. PostgreSQL when
`DATABASE_URL` is set, SQLite fallback; `docker compose up` for local dev.
