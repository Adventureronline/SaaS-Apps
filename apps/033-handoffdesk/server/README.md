# HandoffDesk server

Python FastAPI companion mirroring the app's handoff completeness + draft
logic, **v0.1.0**. Zero LLM calls, no API-key handling server-side
(payloads with extra/key fields are rejected).

Mirrored rules: open sev1/sev2 without next action or owner = critical flag;
unknown severity/status flagged, never guessed; stale open >7d; silences
expiring <24h or already expired; overdue follow-ups; SAMPLE items excluded
from flags/draft/metrics; no real items = metrics `null` (unknown, not zero).

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback (handoffdesk.db)
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `POST /analyze` ({items, now?} → flags, draft
sections, metrics). Only counts are logged — never shift contents.
Tests: `pip install -r requirements-dev.txt && pytest`.
