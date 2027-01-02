# ReadinessDeck — Release Readiness Checklist

App #39 in the SaaS-Apps series (Tier B, N178). **v0.1.0.**

**Simple version:** before you ship, ReadinessDeck gives one honest verdict —
**GO**, **NO-GO**, or **INSUFFICIENT EVIDENCE** — from your release checklist.
A failed check means NO-GO. An unknown check, a waiver without reason +
approver, or expired evidence blocks GO. Unknown never reads as ready.

## What it does
- Releases with an 8-check template (tests, migrations, rollback plan,
  feature flag, docs, support brief, security review, load test) or your own
  checks; each with critical flag, status pass/fail/waived/unknown, owner,
  evidence link (http/https only), evidence expiry, due date.
- Verdict with reasons: blockers list, warnings (ownerless, overdue, critical
  pass without evidence, valid waivers), readiness % with honest denominator
  (ready / all checks; empty checklist = unknown, never 0% or GO).
- Import CSV / JSON / NDJSON (flat rows grouped by release, or nested releases
  with items[]). Bad rows counted with reasons, duplicate checks deduped,
  re-import updates in place and preserves sign-offs.
- Sign-off snapshot: who decided GO/NO-GO, frozen with the verdict/readiness/
  blockers at that moment — later edits don't rewrite history.
- Release history compare (verdict/readiness delta, check changes),
  go/no-go brief export (Markdown, escaped), code-freeze / ship-target
  reminders (.ics with 1-day alarm), backup export/restore round-trip.

## Advance standards
SAMPLE release is labelled, excluded from metrics/exports, auto-purged on
first real import/create. Waivers need reason + approver or they don't count.
Expired evidence stops counting as a pass. Secret-named fields dropped,
secret-shaped values redacted, credential/javascript evidence links refused.
Provenance (source + checked-at) on every release/check. Zero AI calls, no
embedded keys, local-first, no login.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion server (`server/`, PostgreSQL + SQLite fallback, Docker) mirroring
the verdict engine. Distinct launch-deck design, reduced-motion respected,
responsive.

## Run / test
`npm ci && npm test && npm run build` · server: `cd server && pytest`

## Download
Release `readinessdeck-v0.1.0`: Android APK + Windows setup.exe/MSI.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
The verdict is only as honest as the checklist you feed it — it cannot run
your tests or verify evidence contents, only that evidence exists, is linked
safely, and hasn't expired. Sign-off is a local snapshot record, not a
cryptographic signature.
