# AccessWarden — SaaS Access & Permission Auditor (App #16, O44)

**Who has access to what SaaS — admins, leavers, dormant accounts, risky grants?**

Import the users CSV from each app's admin console (Slack, GitHub, Google Workspace…).
AccessWarden flags, in fix order: leavers who still have access, admins without MFA,
dormant 90d+ accounts, external users, admin sprawl (>3 admins per app), and no-MFA users.
Then run an access review: approve/revoke every grant and export the checklist CSV.

Example: Rahul left in August but is still in Slack; an agency dev is GitHub admin with
no MFA and hasn't logged in since September. Both surface as HIGH on the checkpoint.

Honest limit: import-based audit, no live SaaS API connection in v1. Revocation happens
in each SaaS admin console — AccessWarden produces the evidence and the decision list.

## Download
- Android APK + Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/tag/accesswarden-v0.1.0
- Unsigned free build: Windows SmartScreen "More info → Run anyway", Android "install anyway".

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) ·
Capacitor 7 Android (`com.adventurer.accesswarden`) · Tauri 2 / Rust Windows ·
GitHub Actions APK + NSIS/MSI · local-first on-device storage, JSON backup, no account.

Companion backend in `server/`: Python FastAPI (`/grants`, `/grants/{id}/review`,
`/findings`, `/health`), PostgreSQL schema (`server/schema.sql`) with SQLite fallback,
Docker + docker-compose (api + postgres). Findings rules mirror the app exactly.

Run backend: `cd server && docker compose up --build` → http://localhost:8000/docs
