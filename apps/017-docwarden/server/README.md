# DocWarden server

Python FastAPI companion: document register, approval gate (evidence +
approver required, 409 otherwise), gap/coverage engine, framework
checklists. PostgreSQL via `DATABASE_URL` (schema auto-applied), SQLite
in-memory fallback for local dev/tests.

Run: `docker compose up --build` → http://localhost:8000/docs
Tests: `pip install -r requirements-dev.txt && pytest`
