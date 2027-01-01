# HandoffDesk — On-Call Handoff

**Simple version:** your shift ends, the next person starts. HandoffDesk
builds the handoff note from everything still open — unresolved incidents,
silences about to expire, follow-ups due, risky deploys — flags anything
missing an owner or next action, and records the receiver's sign-off.
Nothing gets dropped between shifts.

App #33 in the SaaS-Apps series (Tier A). Local-first, no login, works
offline on Windows PC + Android.

## What it does

- **Shift log** — incidents/alerts, watch items, silences (mutes) with
  expiry, deploys/changes, follow-ups. Import CSV/JSON with
  PagerDuty/Opsgenie-style columns recognised (`incident_id`, `summary`,
  `urgency`, `assigned_to`, `html_url`…); bad rows are skipped and counted.
  Manual add + edit-in-place + delete.
- **Auto-draft handoff** — unresolved incidents (severity-ordered), silences
  expiring <24h, follow-ups due, risky changes, watch items. Copy or
  download as Markdown (escaped; links http/https only).
- **Completeness check** — open SEV1/SEV2 without next action or owner =
  critical gap; unknown severity/status flagged (never guessed); stale
  open >7 days; expired silences; overdue follow-ups.
- **Sign-off** — outgoing → incoming with timestamp and the exact open-item
  list signed over; handoff history kept.
- **Rotation** — who's on call now, countdown to handoff, `.ics` export
  with 30-minute alarm.
- **Backup** — export/restore JSON round-trip (hostile fields sanitised,
  secret-shaped strings redacted).

Advance standards baked in: SAMPLE shift is labelled everywhere, excluded
from metrics, and auto-cleared on first real import/add; unknown never
reads as fine/zero; re-import dedupes (updates in place); every record
shows its source.

## Stack

React + TypeScript, Capacitor (Android), Tauri (Windows). Python FastAPI
companion in `server/` mirrors completeness/draft logic (PostgreSQL schema
+ SQLite fallback, Docker). Zero LLM calls, no keys anywhere.

## Run / test

```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

## Download

Release `handoffdesk-v0.1.0`:
- Android: `HandoffDesk-v0.1.0-debug.apk` (debug-signed; enable
  "Install unknown apps")
- Windows: `HandoffDesk_0.1.0_x64-setup.exe` or
  `HandoffDesk_0.1.0_x64_en-US.msi`

Installers are unsigned (free-only), so SmartScreen may warn —
*More info → Run anyway*.

## Honest limits

- Import is file/paste based — no live PagerDuty/Opsgenie API sync (that
  needs your account token; export from your tool and import here).
- Completeness checks structure, not truth: a wrong next action still
  passes. The sign-off is a local record, not a cryptographic signature.
- Rotation is manual entry; no calendar sync beyond `.ics` export.
