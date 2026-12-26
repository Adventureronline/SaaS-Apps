# OutageLedger server

Python FastAPI companion: dependency register, live Statuspage checks with
auto-incident logging, feature impact map, incident resolve/MTTR.

```bash
docker compose up --build   # api + postgres, http://localhost:8000/docs
# or local SQLite:
pip install -r requirements.txt
uvicorn app.main:app --reload
```

`DATABASE_URL` set → PostgreSQL (`schema.sql`); unset → SQLite fallback.
A failed status fetch records indicator `unknown`, never operational.
