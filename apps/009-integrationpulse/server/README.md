# IntegrationPulse Server — Python companion API

Real backend layer for IntegrationPulse: the same health-check logic as the
app, running server-side so checks can be queued and recorded even when the
phone/PC app is closed.

**Stack:** Python 3.12 · FastAPI · SQLite (stdlib `sqlite3`, real schema) ·
Redis queue + worker · Docker Compose · pytest

## Run it (Docker, recommended)

```bash
cd apps/009-integrationpulse/server
docker compose up --build
```

- API + interactive docs: http://localhost:8000/docs
- Worker processes queued checks from Redis; data persists in volumes.

## Run it (local Python, no Docker)

```bash
cd apps/009-integrationpulse/server
python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
QUEUE_BACKEND=fake .venv/bin/uvicorn app.main:app --port 8000
# separate terminal, real Redis or QUEUE_BACKEND=fake for a dry run:
.venv/bin/python -m app.worker
```

## Try it

```bash
curl -X POST localhost:8000/integrations -H 'content-type: application/json' -d '{
  "name":"GitHub Status","provider":"GitHub",
  "url":"https://www.githubstatus.com/api/v2/status.json",
  "keyword":"indicator","owner":"Platform","criticality":"critical"}'
curl -X POST localhost:8000/integrations/<id>/check      # run + record now
curl -X POST localhost:8000/integrations/<id>/enqueue    # queue for worker
curl localhost:8000/integrations/<id>/uptime?hours=24
curl localhost:8000/incidents
```

## API

| Endpoint | What |
|---|---|
| `GET /health` | service status |
| `POST/GET /integrations`, `GET/PUT/DELETE /integrations/{id}` | CRUD (SQLite) |
| `POST /checks` | ad-hoc check, not stored |
| `POST /integrations/{id}/check` | run + record a check |
| `POST /integrations/{id}/enqueue` | push check job to Redis (202) |
| `GET /queue` | queue depth |
| `GET /integrations/{id}/history` | recorded checks (cap 200) |
| `GET /integrations/{id}/uptime?hours=24` | time-weighted uptime + coverage |
| `GET /incidents` | incident log (3 down opens, 2 up closes) |

## Safety

- SSRF guards on every URL and every redirect hop: http/https only, no
  credentials in URL, metadata/link-local always blocked, LAN/loopback only
  with per-integration `allow_local: true`, hostname resolved and each IP
  checked (DNS-rebinding defence).
- No secrets stored; public health/status endpoints only, same as the app.
- 429 = throttled (degraded), not down. Body read capped at 64 KB for
  keyword checks. Ambient proxy env ignored unless `CHECK_USE_PROXY=1`.

## Tests

```bash
.venv/bin/python -m pytest -q   # 15 tests: CRUD, SSRF, classify, incidents, queue
```
