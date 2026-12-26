# OutageWire — SaaS Dependency Outage Monitor (App #19, O130)

Your product is only as up as the SaaS it stands on. OutageWire watches the
status pages of the dependencies you rely on, logs incidents, and maps each
outage to **your** product features it takes down — so customer comms at 2am
is a lookup, not a guess.

> Renamed from OutageLedger (folder `apps/019-outagewire`, package
> `outagewire`, app id `com.adventurer.outagewire`). On-device data from the
> old name migrates automatically on first launch; the server still honours
> the old `OUTAGELEDGER_DB` env var as a fallback.

## Download

Release pending the rename (no `outagewire-v0.1.0` release published yet —
the links below are the planned tag, they will 404 until it ships):

- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/outagewire-v0.1.0/app-debug.apk
- Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/download/outagewire-v0.1.0/OutageWire_0.1.0_x64-setup.exe
- All releases: https://github.com/Adventureronline/SaaS-Apps/releases/tag/outagewire-v0.1.0

Unsigned builds: Windows SmartScreen → More info → Run anyway; Android →
allow install from this source. Free-only distribution.

## Features

- **Onboarding**: three-step start (check live → map features → keep the
  SAMPLE edition or start blank), dismissible, remembered on device.
- **Live status-page wire**: presets for GitHub, Cloudflare, Discord, OpenAI,
  Vercel, Atlassian (Statuspage `/api/v2/status.json`, CORS `*`), plus any
  custom https Statuspage feed. Custom entries are validated (https, real
  `/api/v2/status.json` path, no credentials, no duplicates) with plain-word
  errors. Check one or all live from the device, 8s timeout covering the
  body, filter/search, worst-first ordering.
- **Robust status parsing**: casing/synonyms (`operational`, `degraded`,
  `partial_outage`…), component-only feeds; anything unreadable stays
  **unknown**, never guessed operational.
- **Impact map**: every dependency mapped to your features (e.g. OpenAI →
  AI chat, Embeddings, Content moderation); front page lists impacted
  features right now, worst first.
- **Incident log**: auto-logged once when a check reports major/critical
  (de-duplicated against open incidents and same-title repeats within 6h),
  resolve with duration, MTTR, formula-guarded CSV export, print report.
- 48-check history bars + uptime % from observed checks, JSON backup,
  SAMPLE edition labelled with all-relative timestamps (6 dependencies,
  6 incidents, 2 open), local-first no login.

## Honest limits

Status pages are vendor-reported and can lag reality. Checks run while the
app is open — no 24/7 background paging in v1. A failed check reads
**unknown**, never "probably fine". Stripe was dropped as a preset after
live verification: `status.stripe.com/api/v2/status.json` returns 404 HTML,
not Statuspage JSON (see `docs/live-status-proof.txt`).

## Stack & architecture

React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest
`src/lib.test.ts`) · Capacitor 7 Android (`com.adventurer.outagewire`) ·
Tauri 2 / Rust Windows (`src-tauri/`, `outagewire_lib::run()`) · GitHub
Actions workflow building APK + NSIS/MSI for Releases · local-first on-device
storage (`outagewire-v1`, migrates `outageledger-v1`), JSON backup
PC ↔ phone, no account.

Companion backend in `server/`: Python FastAPI (`/presets`, `/dependencies`,
`/dependencies/{id}/check` live status fetch + de-duplicated auto-incident,
`/impact`, `/incidents`, `/health`), PostgreSQL `schema.sql` with SQLite
fallback, Dockerfile + docker-compose (api + postgres). Run:
`cd server && docker compose up --build`, docs at http://localhost:8000/docs.
