# VaultVerify server (Python companion)
FastAPI + PostgreSQL (SQLite fallback) + Docker. Mirrors app coverage logic server-side; real SHA-256 hash endpoint.

## Run
```bash
docker compose up --build   # API http://localhost:8000/docs
# or local: pip install -r requirements-dev.txt && uvicorn app.main:app --port 8000
```
## API
- `GET /health` · `POST/GET /jobs` · `POST /drills` · `GET /coverage`
- `POST /hash` multipart file + optional `?expected=<sha256>` → digest, size, match. File streamed, never stored.
Honest limit: evidence manual/imported, no cloud backup integration v1.
