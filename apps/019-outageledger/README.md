# OutageLedger — SaaS Dependency Outage Monitor (App #19, O130)

Your product is only as up as the SaaS it stands on. OutageLedger watches the
status pages of the dependencies you rely on, logs incidents, and maps each
outage to **your** product features it takes down — so customer comms at 2am
is a lookup, not a guess.

## Download

- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/outageledger-v0.1.0/app-debug.apk
- Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/download/outageledger-v0.1.0/OutageLedger_0.1.0_x64-setup.exe
- All releases: https://github.com/Adventureronline/SaaS-Apps/releases/tag/outageledger-v0.1.0

Unsigned builds: Windows SmartScreen → More info → Run anyway; Android →
allow install from this source. Free-only distribution.

## Features

- **Live status-page wire**: presets for GitHub, Cloudflare, Discord, OpenAI,
  Vercel, Atlassian (Statuspage `/api/v2/status.json`, CORS `*`), plus any
  custom https Statuspage URL. Check one or all live from the device.
- **Impact map**: every dependency mapped to your features (e.g. OpenAI →
  AI chat, Embeddings); front page lists impacted features right now.
- **Incident log**: auto-logged when a check reports major/critical,
  resolve with duration, MTTR, formula-guarded CSV export, print report.
- Check history bars + uptime % from observed checks, JSON backup/restore,
  SAMPLE edition labelled, local-first no login.

## Honest limits

Status pages are vendor-reported and can lag reality. Checks run while the
app is open — no 24/7 background paging in v1. A failed check reads
**unknown**, never "probably fine". Stripe was dropped as a preset after
live verification: `status.stripe.com/api/v2/status.json` returns 404 HTML,
not Statuspage JSON (see `docs/live-status-proof.txt`).

## Stack & architecture

React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest
`src/lib.test.ts`) · Capacitor 7 Android (`com.adventurer.outageledger`) ·
Tauri 2 / Rust Windows (`src-tauri/`, `outageledger_lib::run()`) · GitHub
Actions workflow building APK + NSIS/MSI for Releases · local-first on-device
storage, JSON backup PC ↔ phone, no account.

Companion backend in `server/`: Python FastAPI (`/presets`, `/dependencies`,
`/dependencies/{id}/check` live status fetch + auto-incident, `/impact`,
`/incidents`, `/health`), PostgreSQL `schema.sql` with SQLite fallback,
Dockerfile + docker-compose (api + postgres). Run:
`cd server && docker compose up --build`, docs at http://localhost:8000/docs.
