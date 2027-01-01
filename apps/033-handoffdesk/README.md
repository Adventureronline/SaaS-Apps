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
  expiry, deploys/changes (incl. scheduled), follow-ups. Import
  CSV/TSV/JSON/NDJSON incl. real nested **PagerDuty** (assignments, service,
  priority), **Opsgenie** (responders, acknowledged, snoozedUntil, P1–P5)
  and **incident.io** shapes; envelopes `{incident:{…}}`/`{data:{…}}`, BOM,
  spaced headers, epoch/Slack timestamps and timezone offsets handled.
  **Urgency is not severity** — no priority/severity means severity stays
  unknown and flagged. Terminal states (cancelled/declined/merged/
  retracted/suppressed/completed…) map to closed. Import shows a
  **preview merge diff** before applying, with **undo**; no-ID rows dedupe
  via stable content hash (same file twice adds 0), partial re-imports
  preserve local fields, and an older `updated_at` export never overwrites
  or reopens. Manual add + edit-in-place (exact start time/notes/source
  preserved) + delete, quick actions (ack/resolve/reopen/snooze/assign),
  search + kind/status/severity filters.
- **Statuspage** — fetch a public page's summary/incidents/maintenances
  (HTTPS only; private/credential URLs rejected; failure = unknown,
  nothing imported; provenance with checked-at).
- **Auto-draft handoff** — shift narrative fields, changes since the last
  accepted handoff, unresolved incidents (severity-ordered, with status/
  age/due/notes/mitigation), silences/snoozes expiring/expired/unknown-expiry
  (labelled separately), follow-ups due vs unknown-due (unknown is never
  listed as due), scheduled + risky changes, watch items, resolved during
  shift. Copy (clipboard failure reported honestly) or download as
  Markdown (escaped; links http/https only, credential URLs rejected).
- **Completeness check** — open SEV1/SEV2 without next action or owner =
  critical gap; SEV3/SEV4 gaps warned; SEV1/SEV2 impact/mitigation/
  escalation/runbook/next-update checked (overdue promised update =
  critical); unknown severity/status flagged (never guessed); stale open
  >7 days; expired/unknown-expiry silences; overdue follow-ups; scheduled
  changes in the handoff window; items carried across 2+ handoffs.
- **Sign-off** — outgoing → incoming (must differ) creates a **pending**
  handoff with an immutable snapshot of open items; critical gaps require
  a recorded override reason. Receiver accepts or declines; accepted
  unresolved items **carry forward** across shifts with age and carry
  count until closed.
- **Rotation** — primary/secondary, who's on call now, countdown,
  overlap/gap/no-secondary warnings, `.ics` export (UTC, line-folded,
  sample shifts never exported) and bounded `.ics` import (recurrence
  capped).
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

Release `handoffdesk-v0.2.0`:
- Android: `HandoffDesk-v0.2.0-debug.apk` (debug-signed; enable
  "Install unknown apps")
- Windows: `HandoffDesk_0.2.0_x64-setup.exe` or
  `HandoffDesk_0.2.0_x64_en-US.msi`

Installers are unsigned (free-only), so SmartScreen may warn —
*More info → Run anyway*.

## Honest limits

- Import is file/paste based — no live PagerDuty/Opsgenie API sync (that
  needs your account token; export from your tool and import here).
  Statuspage fetch is public-summary only and subject to browser CORS;
  a failed fetch reports unknown rather than guessing.
- Completeness checks structure, not truth: a wrong next action still
  passes. The sign-off is a local record, not a cryptographic signature.
- Rotation is manual/`.ics` entry; floating `.ics` times are read as UTC
  (TZID zones are not converted), recurrence expansion is bounded.
