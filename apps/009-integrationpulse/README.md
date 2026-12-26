# IntegrationPulse — API Integration Health Monitor (App #9, O105)

Your app depends on Stripe/Slack/CRM APIs — which integration is down, slow,
or erroring right now, since when, and who owns it? IntegrationPulse pings
live endpoints **from your device** (first app in the series that does).

## Download
- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/integrationpulse-v0.1.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/integrationpulse-v0.1.0/IntegrationPulse_0.1.0_x64-setup.exe
Unsigned free builds — SmartScreen / unknown-apps warnings expected.

## Features
- Presets verified live 2026-12-25 (GitHub/Cloudflare/Discord/OpenAI/Vercel
  status APIs, JSONPlaceholder, httpbin — all CORS-friendly, see
  `docs/live-preset-proof.txt`, `node scripts/preset-proof.mjs`)
- Check now / Check all (4 concurrent, jitter, no overlap), latency, status,
  keyword-in-body (GET only, body capped), expected status, slow threshold
- States UNKNOWN/UP/SUSPECT/DOWN/RECOVERING/DEGRADED: 3 fails = DOWN opens
  incident, 2 successes = recovered, MTTR, incident log
- Time-weighted uptime with coverage shown; unknown/sleep/closed excluded,
  never counted up; p50/p95 latency, sparklines, history cap 200
- 429 = throttled not down; HEAD 405 suggests GET; auto-check 60s while open
- CSV import/export (token query params redacted, formula-neutralized),
  JSON backup/restore, printable report, down/recovered alerts while open

## Stack
**Frontend/app:** React + TypeScript + Vite, Capacitor (Android), Tauri/Rust
(Windows), GitHub Actions CI/CD.
**Backend (retrofit v0.2, `server/`):** Python + FastAPI companion API,
SQLite schema (integrations/checks/incidents), Redis check queue + worker,
Docker Compose (`docker compose up` in `server/`), pytest. Same
classification/incident/uptime rules server-side, SSRF-guarded checks —
see `server/README.md`.

## Honest limits
- **No secrets/custom headers v1** — public health/status endpoints only.
  Credentials in URL rejected; metadata/link-local blocked; localhost/LAN
  needs per-monitor opt-in. Max 20 monitors.
- Browser fetch: CORS can block full checks. Opaque fallback is labelled
  reachable-unverified and excluded from uptime — never fake-up.
- No background monitoring when app closed; that time is UNKNOWN.
- Uptime is device-observed, not a global SLA measurement.
- GitHub API is 60/hr unauthenticated — preset uses GitHub Status API.
