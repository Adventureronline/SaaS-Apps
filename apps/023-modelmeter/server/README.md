# ModelMeter server

Python FastAPI companion mirroring the app's cost maths. Zero LLM calls, no provider keys.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health`, `GET /prices`, `POST /usage`, `GET /summary`, `POST /estimate`.
Unknown model → cost `null` / estimate 404, never guessed. Tests: `pip install -r requirements-dev.txt && pytest`.
