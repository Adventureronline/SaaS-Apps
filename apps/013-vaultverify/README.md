# VaultVerify — Backup & Recovery Verification (App #13, O34)

**Backups claim success — can you actually restore?**

Downloadable Windows + Android app, local-first, no login. Register backup jobs (source, schedule, retention, last success, owner, RTO/RPO targets), run timed restore drills with checklist, record actual RTO/RPO vs target, verify real SHA-256 checksums on-device, and see coverage gaps: never tested, untested >30 days, failed/partial drill, checksum mismatch or not checked, RTO/RPO over target, stale last backup success (schedule-aware: a weekly job is not "stale" at 6 days).

**Verified means exactly:** latest drill ≤30 days old, result `pass`, checksum proved, RTO/RPO within target, and no other gap. A passing drill without checksum proof does **not** count. Same-day drills: the most recently recorded one wins.

## Stack
React + TypeScript · Tauri (Windows) · Capacitor (Android) · **Python FastAPI companion** (`server/`: jobs/drills/coverage API with the same rules, streaming `/hash` endpoint) · **PostgreSQL** schema with SQLite fallback · **Docker** compose · GitHub Actions CI/CD.

## Downloads
Release `vaultverify-v0.1.0` (parent batch): `app-debug.apk`, `VaultVerify_0.1.0_x64-setup.exe`, MSI. Unsigned warnings expected.

## Data
- Sample data is tagged **SAMPLE** everywhere (cards, drill history, findings, audit CSV) and its dates are generated relative to today and re-dated on load, so it never goes stale. Clear or reset it from the banner / Vault Data tab.
- CSV import supports quoted fields and reports bad rows instead of silently guessing; audit CSV export quotes fields and guards spreadsheet formulas.
- JSON backup/restore is validated before it replaces local data; a bad file imports nothing.
- RTO/RPO targets and actuals, retention and dates are validated in the app and again in the Python API (422 on bad input, including future/impossible dates and truncated expected hashes).

## Run server
```bash
cd server && docker compose up --build  # http://localhost:8000/docs
```

## Tests
```bash
npm test                                   # frontend: coverage math, boundaries, CSV, SHA-256 vectors
cd server && pip install -r requirements-dev.txt && pytest -q
```

## Honest limits
No cloud backup integration v1 — evidence is manual/imported (CSV jobs, drill records). A green backup job is not a restore; only a timed drill with checksum proof counts verified. Browser hashing loads the file into memory — for very large backups use the Python companion's streaming `POST /hash`.
