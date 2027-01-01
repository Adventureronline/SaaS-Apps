# RunbookRehearsal — DR Runbook Tester

**Simple version:** rehearse your disaster-recovery runbook like a stage play, before the real disaster. Import the runbook, run a timed drill step by step, and get an honest verdict: gaps found, RTO met/exceeded/unknown. Rehearsal only — nothing in production is touched.

App #32 in the SaaS-Apps series (Tier A). Local-first, no login, zero AI calls.

## What it does
- **Import** runbooks as Markdown (frontmatter, `# title`, `## steps`, `**Owner:**` lines, tables, code fences kept as step commands, step body preserved), JSON (string steps + aliases like `duration_minutes` / `success_criteria` / `recovery_time_objective`), or CSV/TSV/semicolon — with an **import preview** (skipped rows + reasons) before anything changes, duplicates deduped, secrets redacted. **Fetch public runbooks from GitHub** by URL with provenance (URL + fetched-at) and stale-diff detection on re-fetch; fetch failure = unknown, nothing imported. Re-import preserves **stable step identity** (title, then position) so drill history survives.
- **Steps** with owner, expected duration, dependencies, verification check, rollback step — all editable in place.
- **Gap report**: steps without owner / verification / rollback / expected time (placeholders like TBD/none count as gaps), missing/self/cyclic dependencies, **expected critical path** (parallel branches don't add up) flagged when it already exceeds RTO, readiness score with every deduction listed — rounding can never hide a gap at 100. No steps = readiness *unknown*, never 0.
- **Drill mode**: timed step-by-step checklist — pass / fail / blocked / skip with actual minutes, notes, and **evidence** (note + http/https URL + timestamp) per step. **Skip is never a pass**: 1 pass + 9 skip = 10% and an *Incomplete* verdict. **Wall-clock time is saved** and judged against RTO; each drill stores a **runbook snapshot (version + content hash)** so past verdicts are immune to later edits.
- **RTO + RPO verdicts**: met / exceeded / unknown (blank target or observation = unknown; unknown actuals never count as 0 or "met"). **Predicted RTO** from measured step times on the critical path.
- **Action items**: gaps and fail/blocked steps become owned, dated items that close **only when a later completed drill passes that step**.
- **History + compare**: past drills, improved/regressed steps, duration delta.
- **Schedule**: only *completed* drills reset it (empty/all-pending/all-skip finishes don't), newest drill wins, future-dated drills flagged, local calendar dates.
- **Export** drill + evidence reports as escaped Markdown (version/hash, provenance); **backup/restore** JSON round-trip (secrets stripped, malformed data sanitized). Destructive actions ask first.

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
Release `runbookrehearsal-v0.2.0`: `RunbookRehearsal-v0.2.0-debug.apk` (Android, debug-signed — allow "Install unknown apps") and `RunbookRehearsal_0.2.0_x64-setup.exe` / `RunbookRehearsal_0.2.0_x64_en-US.msi` (Windows, unsigned — SmartScreen: More info → Run anyway).
