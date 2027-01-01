# IntegrationPulse — API Integration Health Monitor (App #9, O105)

Your app depends on Stripe/Slack/CRM APIs — which integration is down, slow,
or erroring right now, since when, and who owns it? IntegrationPulse pings
live endpoints **from your device** (first app in the series that does).

## Download
- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/integrationpulse-v0.3.0/IntegrationPulse-v0.3.0-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/integrationpulse-v0.3.0/IntegrationPulse_0.3.0_x64-setup.exe
Unsigned free builds — SmartScreen / unknown-apps warnings expected.

## Features
- Presets verified live 2026-12-26 (all 7 HTTP 200, CORS-friendly;
  real-endpoint classification proof — 204/503/429/slow/keyword-miss/HEAD —
  in `docs/live-preset-proof.txt`) (GitHub/Cloudflare/Discord/OpenAI/Vercel
  status APIs, JSONPlaceholder, httpbin — all CORS-friendly, see
  `docs/live-preset-proof.txt`, `node scripts/preset-proof.mjs`)
- Check now / Check all (4 concurrent, jitter, no overlap), latency, status,
  keyword-in-body (GET only, body capped), expected status, slow threshold
- States UNKNOWN/UP/SUSPECT/DOWN/RECOVERING/DEGRADED: 3 fails = DOWN opens
  incident (at the first fail), 2 successes = recovered, MTTR, incident log.
  Degraded/429 checks are neutral — they never reset a down or recovery streak
- Time-weighted 24h uptime with coverage shown; unknown/sleep/closed and
  throttled (429) minutes excluded and credited to nobody, slow/keyword
  degraded counts against; p50/p95 latency, sparklines, history cap 200
- 429 = throttled not down (Retry-After shown; expected-429 monitors read UP);
  HEAD 405 suggests GET; auto-check respects each monitor's own interval;
  starter-preset onboarding, worst-first board with attention filter, stale
  badges, relative check times
- Sample data is generated relative to now at the 5-minute interval (12h),
  so its uptime/coverage/incident numbers obey the same rules as real data
- CSV import/export (token query params redacted, formula-neutralized,
  imported rows pass the same URL guard as hand-typed ones), JSON
  backup/restore (sanitized on load), printable report, alerts while open

## Stack
**Frontend/app:** React + TypeScript + Vite, Capacitor (Android), Tauri/Rust
(Windows), GitHub Actions CI/CD.
**Backend (retrofit, `server/`):** Python + FastAPI companion API,
SQLite schema (integrations/checks/incidents), Redis check queue + worker,
Docker Compose (`docker compose up` in `server/`), pytest. Same
classification/incident/uptime rules server-side, SSRF-guarded checks —
see `server/README.md`.

## Honest limits
- **No secrets/custom headers v1** — public health/status endpoints only.
  Credentials in URL rejected; metadata/link-local/reserved blocked
  (incl. IPv4-mapped IPv6 and non-canonical IP spellings); localhost/LAN
  needs per-monitor opt-in. Max 20 monitors.
- Browser fetch: CORS can block full checks. Opaque fallback is labelled
  reachable-unverified and excluded from uptime — never fake-up.
- No background monitoring when app closed; that time is UNKNOWN.
- Uptime is device-observed, not a global SLA measurement.
- GitHub API is 60/hr unauthenticated — preset uses GitHub Status API.

## Advance v0.3.0
- Sample history is excluded from uptime/MTTR; first real import/add/live-check purges SAMPLE data (a sample monitor you live-check is kept, unmarked, with clean history).
- Statuspage preset directory (GitHub, Cloudflare, Discord, OpenAI, Vercel, Stripe, Atlassian, Datadog, Sentry, npm, Docker, Twilio, PagerDuty) — known public Statuspage APIs, verified by your own live check; failure reads unknown, never up. Provenance: source + checked-at shown per monitor.
- Alert webhook (Vault): http/https only, no credentials/private targets; payload is monitor/state/time/status only, secrets redacted, never headers/tokens.
- Edit monitors in place (history kept); backup export/restore round-trip; CSV import dedupes by URL; exports label SAMPLE.
- Background checks, honest limit: auto-check runs while the app is open and catches up on return. Closed-app/OS background monitoring is not promised (Android background work is delayable, ~15-min minimum); closed time is UNKNOWN, never counted as up. CORS-opaque results read reachable-unverified (unknown), excluded from uptime.
