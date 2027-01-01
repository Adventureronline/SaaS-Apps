# RunbookRehearsal — DR Runbook Tester

**Simple version:** rehearse your disaster-recovery runbook like a stage play, before the real disaster. Import the runbook, run a timed drill step by step, and get an honest verdict: gaps found, RTO met/exceeded/unknown. Rehearsal only — nothing in production is touched.

App #32 in the SaaS-Apps series (Tier A). Local-first, no login, zero AI calls.

## What it does
- **Import** runbooks as Markdown (`# title`, `## steps`, `Owner:` / `Expected:` / `Verify:` / `Rollback:` / `Depends on:` lines), JSON, or CSV — aliases understood, bad rows counted, duplicates deduped.
- **Steps** with owner, expected duration, dependencies, verification check, rollback step — all editable in place.
- **Gap report**: steps without owner / verification / rollback / expected time, missing dependencies, dependency cycles, readiness score with every deduction listed. No steps = readiness *unknown*, never 0.
- **Drill mode**: timed step-by-step checklist — pass / fail / blocked / skip with actual minutes vs expected and notes.
- **RTO verdict**: met / exceeded / unknown (unknown actuals never count as 0 or "met").
- **History + compare**: past drills, improved/regressed steps, duration delta.
- **Schedule**: last drilled, cadence, due date, overdue days (never-drilled flagged, sample drills never count).
- **Export** drill report as escaped Markdown; **backup/restore** JSON round-trip (secrets stripped).

## Advance standards
Sample runbook is labelled SAMPLE with relative dates and is auto-purged on first real import/add; sample never counts in scores, schedules, or exports unlabelled. Unknown is never pass/fail/0. Re-import upserts by title. Provenance (source + checked-at) shown. Hostile-tested: dependency cycles, unknown durations, `javascript:` links, secret-shaped strings in imports/exports.

## Stack
React + TypeScript (Capacitor Android, Tauri Windows), Python FastAPI companion (`server/`, PostgreSQL schema + SQLite fallback, Docker). Server mirrors gap/drill scoring; counts only logged; key fields rejected.

## Run / test
```bash
npm ci && npm test && npm run build
npm run dev            # web preview of the shared UI
cd server && pip install -r requirements-dev.txt && pytest
```

## Honest limits
- A drill proves the *rehearsal*, not the real failover; timings are human-entered.
- Markdown parsing covers headings/lists/metadata lines, not every wiki dialect.
- No notifications/background scheduling — overdue state shows when you open the app.

## Download
Release `runbookrehearsal-v0.1.0`: `RunbookRehearsal-v0.1.0-debug.apk` (Android, debug-signed — allow "Install unknown apps") and `RunbookRehearsal_0.1.0_x64-setup.exe` / `RunbookRehearsal_0.1.0_x64_en-US.msi` (Windows, unsigned — SmartScreen: More info → Run anyway).
