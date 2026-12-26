# SpendLedger server (Python companion)
FastAPI + PostgreSQL (SQLite fallback) + Docker. Mirrors portfolio-intelligence logic server-side: overlap categories, vendor concentration (HHI), notice-passed and no-owner findings, FX conversion with unknown currencies excluded (never guessed).

## Run
```bash
cd apps/014-spendledger/server && docker compose up --build
# docs http://localhost:8000/docs ; GET /intelligence?home=INR
```
SQLite-only: `DATABASE_URL=sqlite:///./spendledger.db uvicorn app.main:app --port 8000`
Tests: `pip install -r requirements-dev.txt && pytest -q`
