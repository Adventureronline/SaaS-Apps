# VaultVerify server (Python companion)
FastAPI + PostgreSQL (SQLite fallback) + Docker. Mirrors app coverage logic server-side — verified = recent (≤30d) passing drill **with checksum proof**, RTO/RPO in target, no other gap; schedule-aware backup staleness; same-day drills ordered by `created_at` (most recent wins). Real streaming SHA-256 hash endpoint.

## Run
```bash
docker compose up --build   # API http://localhost:8000/docs
# or local: pip install -r requirements-dev.txt && uvicorn app.main:app --port 8000
```
## API
- `GET /health` · `POST/GET /jobs` · `POST/GET /drills` · `GET /coverage`
- `POST /hash` multipart file + optional `?expected=<sha256>` → digest, size, match. File streamed, never stored. A malformed/truncated `expected` is a 422, not a false "mismatch".
- Validation: non-empty job name, retention 1–3650d, RTO target 1–10080m, RPO target 1–43200m, actuals ≥0, dates real and not in the future — bad input is 422, unknown drill job is 404.
Honest limit: evidence manual/imported, no cloud backup integration v1.
