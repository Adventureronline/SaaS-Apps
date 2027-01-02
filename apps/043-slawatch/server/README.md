# SLAWatch API

FastAPI companion mirroring SLAWatch's evaluation: `GET /health`, `POST /analyze`
(tickets + optional policies → breach/at-risk/met/unknown/excluded counts, honest
attainment, per-ticket verdicts). Unknown timestamps never count as met; cancelled
and sample tickets are excluded. Secret-shaped values and unknown fields are rejected
(422); only counts are logged (PostgreSQL via `DATABASE_URL`, else SQLite).

```bash
pip install -r requirements-dev.txt
python -m pytest
uvicorn app.main:app --port 8000
# or: docker compose up --build
```
