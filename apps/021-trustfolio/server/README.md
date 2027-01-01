# TrustFolio server · v0.2.0
Python FastAPI companion: trust items register (POST/PUT edit-in-place/GET), publish gate 409 mirroring the UI (safe http/https evidence + valid unexpired expiry required; unknown/invalid/expired expiry and `javascript:`/`data:` evidence blocked), duplicate-item 409, readiness/findings (score `null` when no items — unknown, never fake 0), static HTML export (publishable items only, safe evidence hrefs), live status presets with source + checked-at (unknown never operational).
```bash
docker compose up --build   # api + postgres, http://localhost:8000/docs
pip install -r requirements.txt && uvicorn app.main:app --reload  # SQLite fallback
```
`DATABASE_URL` set → PostgreSQL (`schema.sql`); unset → SQLite.
