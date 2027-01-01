# VaultVerify server (Python companion) · v0.3.0
FastAPI + PostgreSQL (SQLite fallback) + Docker. Mirrors app coverage logic server-side — verified = recent (≤30d) passing drill **with checksum proof**, RTO/RPO in target, immutability confirmed, no other gap; unknowns (0 targets/retention, empty last-success, null immutability) read as not assessed and block verified; empty vault coverage `pct: null`, never 0%. Schedule-aware backup staleness; same-day drills ordered by `created_at` (most recent wins); derived worst backup interval from `backup_timestamps` checked against the RPO target. Real streaming SHA-256 hash endpoint. Import parsing (restic/borg/AWS Backup/CSV) happens in the app; the API stores the parsed jobs with provenance.

## Run
```bash
docker compose up --build   # API http://localhost:8000/docs
# or local: pip install -r requirements-dev.txt && uvicorn app.main:app --port 8000
```
## API
- `GET /health` (includes version) · `POST/GET /jobs` · `PUT /jobs/{id}` (edit in place) · `POST/GET /drills` · `PUT /drills/{id}` · `GET /coverage` · `GET /drill-due`
- `POST /jobs` with a matching `external_key` refreshes evidence in place (re-import dedupes; hand-set fields survive) and returns 200 instead of creating a duplicate.
- Job fields: `immutable` (true/false/null=unknown), `backup_timestamps` (ISO list, validated, deduped), `provenance`, `imported_at`, `external_key`. Credentials embedded in `source`/`external_key` URLs are redacted before storing.
- Drill fields: `rpo_source` (`manual`|`derived`), `backup_point_at` (ISO, not future).
- `POST /hash` multipart file + optional `?expected=<sha256>` → digest, size, match. File streamed, never stored. A malformed/truncated `expected` is a 422, not a false "mismatch".
- Validation: non-empty job name, retention/targets 0 (=unknown) to their caps, actuals ≥0, dates/timestamps real and not in the future — bad input is 422, unknown job/drill is 404.
Honest limit: evidence manual/imported, no live cloud connection.
