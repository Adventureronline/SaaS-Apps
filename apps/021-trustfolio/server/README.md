# TrustFolio server
Python FastAPI companion: trust items register, publish-without-evidence 409 gate, readiness/findings, static HTML export, live status presets (unknown never operational).
```bash
docker compose up --build   # api + postgres, http://localhost:8000/docs
pip install -r requirements.txt && uvicorn app.main:app --reload  # SQLite fallback
```
`DATABASE_URL` set → PostgreSQL (`schema.sql`); unset → SQLite.
