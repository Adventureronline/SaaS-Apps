# RetentionRadar server
Python FastAPI + PostgreSQL (SQLite fallback). `docker compose up --build` → http://localhost:8000/docs
Endpoints: GET /health · POST/GET /records (status + delete-by computed server-side, hold requires reason 422) · GET /findings (mirrors src/lib.ts) · POST/GET /disposals (409 when record set is under legal hold)
