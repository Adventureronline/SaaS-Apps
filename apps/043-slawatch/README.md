# SLAWatch — Internal SLA Monitor

**Simple version:** import your internal tickets (Jira or ServiceNow export), set an SLA
policy per priority, and see which tickets are **breached, at risk, met — or honestly
unknown**. The clock runs in business hours and freezes while a ticket is paused/on hold.
Cancelled tickets never count, and a ticket with missing timestamps is never counted as met.

App #43 in the SaaS-Apps campaign (Tier B, N150 Internal SLA Monitor). Download-only:
Windows PC + Android mobile, local-first, no login.

## What it does

- **Import** CSV/JSON/NDJSON with Jira aliases (`key`, `fields.summary`, `priority.name`,
  `status.name`, `created`, `resolutiondate`, assignee `displayName`) and ServiceNow aliases
  (`number`, `short_description`, `1 - Critical`, `state`, `opened_at`, `assignment_group`).
  Import preview with skipped-row reasons; re-import dedupes/updates by ticket key.
- **Policies per priority** (editable): P1 response 1h / resolution 8h, P2 4h/24h,
  P3 8h/40h, P4 24h/80h — measured in **business hours** on a simple calendar
  (Mon–Fri 09:00–17:00 local by default).
- **Paused clock:** on-hold/pending tickets freeze at pause start; accumulated paused
  minutes are excluded from the resolution clock.
- **Verdicts:** breach / at-risk (≥75% of target used) / met / **unknown** / excluded
  (cancelled), each with plain-language reasons and over-by amounts.
- **Honest attainment:** % met over resolved tickets with known clocks only. Unknown and
  cancelled tickets are excluded from the denominator and counted separately; with no
  resolved known tickets attainment is *unknown*, never 0% or 100%.
- **Aging buckets** for open tickets, **team leaderboard**, **breach reasons** list.
- **Export** an escaped Markdown report; backup export/restore round-trip.
- Advance standards: SAMPLE data is labelled, excluded from every metric/export, and
  auto-purged on first real import/add; edit-in-place; provenance (source + checked-at);
  confirm before destructive actions; secret-named fields dropped and secret-shaped
  values redacted/refused on import, backup, and server.

## Stack

React + TypeScript (Capacitor Android, Tauri Windows), Python FastAPI companion server
(PostgreSQL via `DATABASE_URL`, SQLite fallback, Docker/compose) mirroring the evaluation
logic at `POST /analyze` with counts-only logging. Zero AI calls, no embedded keys.

## Honest limits

- Judges from your export — no live Jira/ServiceNow sync, no reminder sending.
- Business calendar is a simple weekly window: no public-holiday list, one timezone
  (device local). First-response time only counts if your export carries it; otherwise
  that clock is unknown for resolved tickets.
- Pause history is a single accumulated-minutes figure plus current pause start,
  not a full status-transition timeline.

## Run / test

```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && python -m pytest
```

## Download

Release `slawatch-v0.1.0`: Android `SLAWatch-v0.1.0-debug.apk`, Windows
`SLAWatch_0.1.0_x64-setup.exe` / MSI. Installers are unsigned/debug-signed (free-only):
Android may ask "Install unknown apps"; Windows SmartScreen: More info → Run anyway.
