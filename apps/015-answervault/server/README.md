# AnswerVault server
Python FastAPI + PostgreSQL (schema.sql) / SQLite fallback + Docker.
Run: `docker compose up --build` → http://localhost:8000/docs
Endpoints: /health /answers /questions /match /gaps /stale /stats, POST /questions/{id}/approve (matched only).
Same matching rules as the app (`src/lib.ts`): stemming/synonyms, transit-vs-rest
conflict guard, one-shared-word confidence cap, ambiguity cap. Expired answers
are never matched; gaps carry a reason; re-running /match demotes approvals
whose answer expired. Approver required; past expiry dates rejected. No LLM.
Tests: `pip install -r requirements-dev.txt && python -m pytest tests/ -q`
