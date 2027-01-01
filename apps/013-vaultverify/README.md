# VaultVerify — Backup & Recovery Verification (App #13, O34) · v0.3.0

**Backups claim success — can you actually restore?**

Downloadable Windows + Android app, local-first, no login. Register backup jobs (source, schedule, retention, last success, owner, RTO/RPO targets, immutability/air-gap flag), run timed restore drills with checklist, record actual RTO/RPO vs target, verify real SHA-256 checksums on-device, and see coverage gaps: never tested, untested >30 days, failed/partial drill, checksum mismatch or not checked, RTO/RPO over target, stale last backup success (schedule-aware: a weekly job is not "stale" at 6 days), no/unknown immutability, and backup intervals wider than the RPO target.

**Verified means exactly:** latest drill ≤30 days old, result `pass`, checksum proved, RTO/RPO within target, immutability confirmed, and no other gap. Unknowns (missing target, retention, last success, immutability) read as **unknown / not assessed** — never as pass, safe, or 0%. An empty vault shows coverage **unknown**, not 0%. Same-day drills: the most recently recorded one wins.

## Imports (real evidence, with provenance)
- **restic**: `restic snapshots --json` — grouped by hostname + paths; snapshot times become known backup points.
- **borg**: `borg list --json` (or borg text list) — archives grouped into series; repository shown as provenance (credentials in URLs are redacted before storing).
- **AWS Backup**: job-report CSV — only `COMPLETED` jobs count as backup evidence; failed/aborted jobs are counted and reported, not hidden.
- **CSV**: name, source, owner, schedule, retentionDays, lastSuccess, rtoTargetMin, rpoTargetMin, immutable.
Bad rows are skipped **and counted**. Fields a source does not carry (targets, retention, immutability, vault lock) stay unknown until you edit the job — never fabricated defaults, and an invalid last-success date is left unknown, not faked as today. Re-importing the same file **dedupes** (updates evidence, unions backup points, preserves hand-set fields) instead of double-counting. Every imported job shows source + imported-at.

**RPO derived from timestamps:** known backup points give the worst backup interval (derived RPO exposure) in coverage; in a drill, picking the backup point you restored derives RPO actual from its timestamp — manual override stays available and is labelled manual.

**Drill-due reminders:** an in-app digest lists never-tested and >30d-untested jobs, oldest first, with one-tap drill start. Jobs and drills are editable in place (history preserved).

## Stack
React + TypeScript · Tauri (Windows) · Capacitor (Android) · **Python FastAPI companion** (`server/`: jobs/drills/coverage/drill-due API with the same rules, edit + dedupe-upsert endpoints, streaming `/hash`) · **PostgreSQL** schema with SQLite fallback · **Docker** compose · GitHub Actions CI/CD.

## Downloads
v0.3.0 advance pass: release `vaultverify-v0.3.0` with `app-debug.apk`, `VaultVerify_0.3.0_x64-setup.exe`, MSI (published by the parent batch). Unsigned warnings expected.

## Data
- Sample data is tagged **SAMPLE** everywhere and its dates are generated relative to today. The **first real job/import/drill auto-clears it**; while real and sample coexist, sample is excluded from coverage, totals, findings and exports. A sample-only export labels every row SAMPLE; JSON backup labels `containsSample`.
- Audit CSV export quotes fields, guards spreadsheet formulas, and includes immutability, provenance, imported-at, backup-point count and derived interval.
- JSON backup/restore is validated, whitelist-only (stray secret fields are dropped, never restored or exported), and round-trip tested; a bad file imports nothing.

## Run server
```bash
cd server && docker compose up --build  # http://localhost:8000/docs
```

## Tests
```bash
npm test                                   # frontend: coverage/unknowns, importers, dedupe, derived RPO, round-trip, hostile input
cd server && pip install -r requirements-dev.txt && pytest -q
```

## Honest limits
No live cloud backup connection — evidence is manual/imported (CSV, restic, borg, AWS Backup report, drill records) with provenance shown. A green backup job is not a restore; only a timed drill with checksum proof counts verified. Drill-due reminders are in-app only (no background push). Browser hashing loads the file into memory — for very large backups use the Python companion's streaming `POST /hash`.
