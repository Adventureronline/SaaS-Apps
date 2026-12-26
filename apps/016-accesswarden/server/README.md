# AccessWarden server
Python FastAPI + PostgreSQL (SQLite fallback). `docker compose up --build` → http://localhost:8000/docs
Endpoints: GET /health · POST/GET /grants (POST upserts by app+identity, keeps review decision; validates employment/review/last_login) · POST /grants/{id}/review · GET /findings (mirrors src/lib.ts findings)
