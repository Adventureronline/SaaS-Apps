# AnswerLedger server
Python FastAPI + PostgreSQL (schema.sql) / SQLite fallback + Docker.
Run: `docker compose up --build` → http://localhost:8000/docs
Endpoints: /health /answers /questions /match /gaps /stale, POST /questions/{id}/approve (matched only).
Expired answers never matched; gaps stay gaps; no LLM.
