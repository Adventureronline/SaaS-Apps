# SpendScope server (Python companion)
FastAPI + PostgreSQL (SQLite fallback) + Docker. v0.3.0. Mirrors portfolio-intelligence logic server-side (incl. edit-in-place `PUT /subs/{id}` and prorated final-month forecast): per-seat overlap ceilings, vendor concentration (HHI), renewal radar, 12-month cash forecast, duplicate/notice-passed/no-owner findings, FX conversion with unknown currencies excluded (never guessed) and default rates labelled SAMPLE RATES until caller supplies eur/gbp/inr.

## Run
```bash
cd apps/014-spendledger/server && docker compose up --build
# docs http://localhost:8000/docs ; GET /intelligence?home=INR
```
SQLite-only: `DATABASE_URL=sqlite:///./spendledger.db uvicorn app.main:app --port 8000`
Tests: `pip install -r requirements-dev.txt && pytest -q`
