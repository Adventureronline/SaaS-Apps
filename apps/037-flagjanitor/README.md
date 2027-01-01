# FlagJanitor — Feature Flag Cleanup Manager

App #37 in the SaaS-Apps series (Tier B, N177). **v0.1.0.**

**Simple version:** import your feature-flag export and FlagJanitor tells you
which flags are safe to sweep out, which need a human review, and which must
stay — with every point of the stale score shown. Permanent flags are never
stale, archived flags are excluded, and a flag whose last-evaluated date is
unknown is **never** called safe to delete.

## What it does
- Import CSV / JSON / NDJSON with LaunchDarkly, Flagsmith or Unleash-ish
  fields (key, kind/type, created, last evaluated/seen, owner/maintainer,
  tags, archived). Bad rows counted with reasons; duplicate keys deduped.
- Transparent stale score: age + days since evaluated + ownerless + no/past
  expiry, each deduction listed. Categories: cleanup-ready / review / keep /
  unknown / archived. Recently evaluated flags cap at review.
- Owner chase list (ownerless first), age buckets, per-flag cleanup checklist
  (remove code → remove config → verify), cleanup plan export (Markdown,
  escaped), re-import diff (new / removed / changed; partial imports never
  delete, full-snapshot mode drops removed flags).
- Manual add + edit-in-place, search/filter, backup export/restore round-trip.

## Advance standards
SAMPLE flags are labelled, excluded from metrics/exports, and auto-purged on
the first real import/add. Unknown kind/created/last-evaluated never reads as
cleanup-ready. Secret-named fields are dropped and secret-shaped values
redacted/refused on import and backup restore. Every flag carries provenance
(source + checked-at). Zero AI calls, no embedded keys, local-first, no login.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion server (`server/`, PostgreSQL + SQLite fallback, Docker) mirroring
the scoring engine. Distinct janitor/flag-bunting design, reduced-motion
respected, responsive.

## Run / test
`npm ci && npm test && npm run build` · server: `cd server && pytest`

## Download
Release `flagjanitor-v0.1.0`: Android APK + Windows setup.exe/MSI.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
Staleness is judged from the export you give it — if last-evaluated is missing
or wrong, the flag reads unknown/review, not cleanup-ready. It never deletes
flags in your provider; it produces the plan and checklist for a human.
