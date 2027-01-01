# QuestDesk server (v0.3.0)
Python FastAPI + PostgreSQL (schema.sql) / SQLite fallback + Docker.
Run: `docker compose up --build` → http://localhost:8000/docs
Endpoints: /health /answers (POST, GET, PUT edit-in-place, GET /answers/{id}/history)
/questions (dedupe on re-import, assignee/deadline/source) /match /gaps /stale
/overdue /stats (coverage_pct null = unknown when no questions),
POST /questions/{id}/approve (matched only).
Same rules as the app (`src/lib.ts`): stemming/synonyms, transit-vs-rest
conflict guard, one-shared-word confidence cap, ambiguity cap. Stale answers
are never matched — including no-expiry answers past the default 365-day
review period from approval, and unknown-freshness answers; gaps carry a
reason; re-running /match demotes approvals whose answer went stale.
Approver required; past/invalid expiry and non-http(s) evidence rejected.
XLSX import/export, CAIQ/NIST starter sets and SAMPLE handling live in the
app. No LLM.
Tests: `pip install -r requirements-dev.txt && python -m pytest tests/ -q`
