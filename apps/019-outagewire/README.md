# OutageWire — SaaS Dependency Outage Monitor (App #19, O130) · v0.3.0

Your product is only as up as the SaaS it stands on. OutageWire watches the
status pages of the dependencies you rely on, logs their real incident
history, and maps each outage to **your** product features it takes down —
so customer comms at 2am is a lookup, not a guess.

> Renamed from OutageLedger (folder `apps/019-outagewire`, package
> `outagewire`, app id `com.adventurer.outagewire`). On-device data from the
> old name migrates automatically on first launch; the server still honours
> the old `OUTAGELEDGER_DB` env var as a fallback.

## Download

Planned release tag `outagewire-v0.3.0` (links will 404 until it ships —
nothing is published by the advance pass itself):

- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/outagewire-v0.3.0/app-debug.apk
- Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/download/outagewire-v0.3.0/OutageWire_0.3.0_x64-setup.exe
- Windows MSI: https://github.com/Adventureronline/SaaS-Apps/releases/download/outagewire-v0.3.0/OutageWire_0.3.0_x64_en-US.msi
- All releases: https://github.com/Adventureronline/SaaS-Apps/releases/tag/outagewire-v0.3.0

Unsigned builds: Windows SmartScreen → More info → Run anyway; Android →
allow install from this source. Free-only distribution.

## What's new in v0.3.0 (advance pass)

Sample purge on first live check; Statuspage summary/incidents real
history; component-level status; time-weighted uptime.

- **No fake first impression**: fresh installs start blank. The SAMPLE
  edition loads only via explicit "Load sample", is bannered, and is
  excluded from every metric, count and export even before it is purged.
  The first live check, real add or backup import **auto-purges** all
  sample checks/incidents/statuses (checked sample presets survive as real
  dependencies with their feature mapping). CSV exports real incidents only
  and note when sample was excluded; JSON backups carry `containsSample`.
- **Real Statuspage history**: each live check fetches
  `/api/v2/summary.json` (overall status + components + unresolved
  incidents) and `/api/v2/incidents.json` (incident history) for presets
  and custom Statuspage base URLs, merging incidents deduped by vendor id —
  re-checks update resolution in place, never duplicate. Every status and
  incident carries provenance: source URL + checked-at. Incident-history
  failure is reported, never read as "no incidents".
- **Component-level status**: components list with their own status;
  overall vs worst-component shown side by side; a dependency can map to
  one named component, whose status then drives impact. Missing/unknown
  component reads **unknown**, never the green overall.
- **Time-weighted uptime**: each check is weighted by time until the next
  (2h cap per segment; unknown segments and unobserved gaps leave the
  denominator). Insufficient observed history reads unknown — never 100%
  or 0%. MTTR counts only real, validly-dated resolved incidents;
  future/invalid ones are flagged and excluded.
- **Edit in place** for dependencies (name, feed, features, owner,
  criticality, mapped component) and incidents (title, note, impact,
  resolved); backup export/import round-trips and dedupes on re-import.
- **Hostile-input guards**: custom URLs must be public https (localhost,
  private/reserved IPs, metadata hosts and `javascript:` refused — basic
  SSRF guard, server does not follow redirects); incident links render
  only if public https; CSV export is formula-guarded; backup import
  sanitises feeds/links/indicators.
- **Auto-poll while open** (optional, 5 min, stoppable). No background
  paging and no notifications are promised.

## Features

- **Live status-page wire**: presets for GitHub, Cloudflare, Discord,
  OpenAI, Vercel, Atlassian, plus any custom Statuspage base URL
  (`https://status.example.com`) or feed URL. Check one or all live from
  the device, 8s timeout covering the body, filter/search, worst-first.
- **Robust status parsing**: casing/synonyms (`operational`, `degraded`,
  `partial_outage`…), component-only feeds; anything unreadable — and any
  failed fetch — stays **unknown**, never guessed operational or outage.
- **Impact map**: every dependency mapped to your features (e.g. OpenAI →
  AI chat, Embeddings, Content moderation); front page lists impacted
  features right now, worst first.
- **Incident log**: real vendor history merged by id, plus a deduped
  auto-incident when a check reports major/critical with no vendor
  incident listed; resolve/edit with duration, MTTR, CSV export, print.
- 48-check history bars, JSON backup import/export, local-first no login,
  responsive, reduced-motion respected.

## Honest limits

Status pages are vendor-reported and can lag reality. Checks and auto-poll
run only while the app is open — no 24/7 background paging, no
notifications. A failed check reads **unknown**, never "probably fine".
Uptime reflects only time actually observed between checks (capped
segments), so a freshly added dependency honestly reads unknown until
enough real history accumulates. The SSRF guard is basic (host/IP-literal
checks, no DNS resolution), so treat custom feeds as untrusted input.
Stripe was dropped as a preset after live verification:
`status.stripe.com/api/v2/status.json` returns 404 HTML, not Statuspage
JSON (see `docs/live-status-proof.txt`).

## Stack & architecture

React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`,
Vitest `src/lib.test.ts`) · Capacitor 7 Android
(`com.adventurer.outagewire`) · Tauri 2 / Rust Windows (`src-tauri/`,
`outagewire_lib::run()`) · GitHub Actions workflow building APK + NSIS/MSI
for Releases · local-first on-device storage (`outagewire-v1`, migrates
`outageledger-v0.3.0`), JSON backup PC ↔ phone, no account.

Companion backend in `server/` (v0.3.0): Python FastAPI (`/presets`,
`/dependencies` + `PATCH` edit, `/dependencies/{id}/check` summary +
incidents fetch with component status and deduped incident merge,
`/impact`, `/metrics` time-weighted uptime + valid-only MTTR, `/incidents`
+ `PATCH`, `/backup` + `/backup/import`, `/health`), PostgreSQL
`schema.sql` with SQLite fallback and in-place column migration,
Dockerfile + docker-compose (api + postgres). Run:
`cd server && docker compose up --build`, docs at http://localhost:8000/docs.
