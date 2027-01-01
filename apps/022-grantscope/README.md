# GrantScope — Cloud IAM Change Auditor (App #22, N133) · v0.2.0

Who changed cloud permissions — and did anyone quietly become admin?

Import AWS CloudTrail JSON, GCP audit-log JSON, Azure Activity Log JSON, or CSV
(paste or file). Findings: admin-level grants, privilege-escalation paths,
public principals, keys created for others. Detach/remove/revoke/delete of
admin access is reported as a LOW removal — never as a grant or escalation.
Snapshot diff: added/removed grants, new admins, dormant principals (>90d);
unknown last-activity stays unknown, never dormant. Snapshot sides also accept
an AWS IAM credential-report CSV (dormant from password/key last-used dates)
and AWS get-account-authorization-details JSON (users/groups/roles/policies,
inline/full-admin policy detection).

Local-first: your audit (events, snapshots, finding status/notes, editable
snapshot rows) persists on-device across reloads. SAMPLE data is labelled,
excluded from totals and exports, and auto-clears on your first real import.
Re-imports are deduped, bad rows are counted and reported (never silently
dropped), every record carries source + imported-at provenance, and
secret/credential fields in imports are stripped and never exported.
Formula-guarded audit CSV export (real data only) plus JSON backup
export/restore.

Honest limit: import-based audit of logs you export. No live cloud account
connection, no credentials asked, nothing uploaded. Absence in an export is
not proof nothing happened.

## Stack & architecture
React 19 + TypeScript + Vite · Capacitor 7 Android (`com.adventurer.grantscope`)
· Tauri 2 / Rust Windows · Python FastAPI server (`server/`, /import /snapshot
/events /findings /health, same removal-safe rules) · PostgreSQL schema
(`server/schema.sql`) + SQLite fallback · Docker + docker-compose
(api+postgres) · GitHub Actions APK + NSIS/MSI.

Run server: `cd server && docker compose up --build` → http://localhost:8000/docs

Downloads (v0.2.0, after release): https://github.com/Adventureronline/SaaS-Apps/releases/tag/grantscope-v0.2.0
Unsigned installers: Windows SmartScreen More info → Run anyway; Android install anyway.
