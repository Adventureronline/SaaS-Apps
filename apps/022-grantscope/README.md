# GrantScope — Cloud IAM Change Auditor (App #22, N133)

Who changed cloud permissions — and did anyone quietly become admin?

Import AWS CloudTrail JSON, GCP audit-log JSON, Azure Activity Log JSON, or CSV.
Findings: admin-level grants, privilege-escalation paths, public principals,
keys created for others. Snapshot diff: added/removed grants, new admins,
dormant principals (>90d). Formula-guarded audit CSV export.

Honest limit: import-based audit of logs you export. No live cloud account
connection, no credentials asked, nothing uploaded. Absence in an export is
not proof nothing happened. SAMPLE data labelled.

## Stack & architecture
React 19 + TypeScript + Vite · Capacitor 7 Android (`com.adventurer.grantscope`)
· Tauri 2 / Rust Windows · Python FastAPI server (`server/`, /import /events
/findings /health) · PostgreSQL schema (`server/schema.sql`) + SQLite fallback
· Docker + docker-compose (api+postgres) · GitHub Actions APK + NSIS/MSI.

Run server: `cd server && docker compose up --build` → http://localhost:8000/docs

Downloads (v0.1.0, after release): https://github.com/Adventureronline/SaaS-Apps/releases/tag/grantscope-v0.1.0
Unsigned installers: Windows SmartScreen More info → Run anyway; Android install anyway.
