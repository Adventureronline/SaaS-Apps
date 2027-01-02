# ContractorWatch — Contractor Access Expiry Manager

App #40 in the SaaS-Apps series (Tier B, N160). **v0.1.0.**

**Simple version:** import your contractor access grants and ContractorWatch
shows whose access already expired but is still switched on (critical), who
expires within 7/30 days, and which grants have no expiry, no sponsor, or
haven't been used in 30+ days. An unknown end date is **never** called safe,
and revoked access never alerts.

## What it does
- Import CSV / JSON / NDJSON with IdP/HR-ish fields (person/contractor,
  company/vendor, sponsor/manager, systems/application, access level/role,
  start/end dates, last login/used, status/enabled). Bad rows counted with
  reasons; duplicate grants deduped; import preview shows the diff before
  applying (partial imports never delete, full-snapshot mode drops removed).
- Findings with severity: expired-but-still-active (critical, admin called
  out), expiring ≤7d / ≤30d, no-expiry, unknown-end, sponsorless, dormant
  ≥30d, unknown last-used/status. A blank end-date column means *no expiry*;
  a missing column means *unknown* — the two are never confused.
- Extension workflow: extending access requires a recorded re-approval
  (who approved, when, why); a stale re-import cannot undo it. Revoke closes
  a grant so it never alerts again.
- Sponsor chase list (sponsorless first), per-person deprovision checklist
  (disable account → revoke tokens → remove groups → verify), expiry
  reminders (.ics, 7-day alarm), audit list export (Markdown escaped, CSV
  formula-guarded), manual add + edit-in-place, search/filter, backup
  export/restore round-trip.

## Advance standards
SAMPLE grants are labelled, excluded from metrics/exports, and auto-purged on
the first real import/add. Unknown end date/status/last-used never reads as
safe. Secret-named fields are dropped and secret-shaped values
redacted/refused on import, manual entry and backup restore. Every grant
carries provenance (source + checked-at). Zero AI calls, no embedded keys,
local-first, no login.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion server (`server/`, PostgreSQL + SQLite fallback, Docker) mirroring
the findings engine. Distinct watch/badge design (scanning ID badge),
reduced-motion respected, responsive.

## Run / test
`npm ci && npm test && npm run build` · server: `cd server && pytest`

## Download
Release `contractorwatch-v0.1.0`: Android APK + Windows setup.exe/MSI.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
Findings are judged from the export you give it — if last-used or status is
missing or wrong, the grant reads attention/unknown, not ok. It never
provisions or revokes access in your IdP; it produces the audit list,
checklist and reminders for a human. Extension records are a local
re-approval log, not a signature.
