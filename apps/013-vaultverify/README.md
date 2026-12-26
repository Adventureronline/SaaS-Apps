# VaultVerify — Backup & Recovery Verification (App #13, O34)

**Backups claim success — can you actually restore?**

Downloadable Windows + Android app, local-first, no login. Register backup jobs (source, schedule, retention, last success, owner, RTO/RPO targets), run timed restore drills with checklist, record actual RTO/RPO vs target, verify real SHA-256 checksums on-device, and see coverage gaps: never tested, untested >30 days, failed drill, checksum mismatch, RTO/RPO over target.

## Stack
React + TypeScript · Tauri (Windows) · Capacitor (Android) · **Python FastAPI companion** (`server/`: jobs/drills/coverage API, streaming `/hash` endpoint) · **PostgreSQL** schema with SQLite fallback · **Docker** compose · GitHub Actions CI/CD.

## Downloads
Release `vaultverify-v0.1.0` (parent batch): `app-debug.apk`, `VaultVerify_0.1.0_x64-setup.exe`, MSI. Unsigned warnings expected.

## Run server
```bash
cd server && docker compose up --build  # http://localhost:8000/docs
```

## Honest limits
No cloud backup integration v1 — evidence is manual/imported (CSV jobs, drill records). A green backup job is not a restore; only a timed drill with checksum proof counts verified. Sample data labelled SAMPLE.
